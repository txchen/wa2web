import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("./pack/sw-pack.js", import.meta.url), "utf8");
const hash = data => createHash("sha256").update(data).digest("hex").slice(0, 16);
const chunk = "chunks/" + hash("good") + ".bin";
const asset = "assets/audio/voice/test.ogg";
const index = JSON.stringify({
  version: 1, profile: "test", chunks: [chunk], chunkSizes: [4],
  mimes: ["audio/ogg"], files: { [asset]: [0, 0, 4, 0] },
});
const base = "https://example.test/g/wa2/";

function worker(entries, scope = base, revision = hash(index), payload = index) {
  const root = scope.endsWith("/") ? scope : scope + "/";
  const handlers = {};
  const state = { offline: false, requests: [], reads: 0, bytes: "good" };
  const cache = {
    keys: async () => Array.from(entries.keys(), url => new Request(url)),
    delete: async key => entries.delete(key.url),
    put: async (url, res) => entries.set(url, res),
    match: async url => {
      if (url === root + chunk) state.reads++;
      return entries.get(url)?.clone();
    },
  };
  const self = {
    registration: { scope }, location: new URL(scope), PACK_INDEX_REVISION: revision,
    clients: { claim: async () => {} },
    addEventListener(name, fn) { handlers[name] = fn; },
  };
  runInNewContext(source, {
    self, URL, Response, TextDecoder, crypto, caches: { open: async () => cache },
    fetch: async (url, options) => {
      state.requests.push([url, options?.cache]);
      if (state.offline) throw new Error("offline");
      return new Response(url === root + "pack-index.json" ? payload : await state.download());
    },
  });
  state.download = () => state.bytes;
  state.activate = () => {
    let done;
    handlers.activate({ waitUntil: task => { done = task; } });
    return done;
  };
  state.fetch = path => {
    let response;
    handlers.fetch({ request: new Request(root + path), respondWith: task => { response = task; } });
    return response;
  };
  return state;
}

test("activation prunes only stale chunks in the worker's own directory", async () => {
  const entries = new Map();
  const hq = "https://example.test/g/wa2-hq/";
  for (const scope of [base, hq]) {
    entries.set(scope + chunk, new Response("good"));
    entries.set(scope + "chunks/old.bin", new Response("old"));
  }
  await worker(entries).activate();
  assert(!entries.has(base + "chunks/old.bin"));
  assert(entries.has(hq + "chunks/old.bin"));
  await worker(entries, hq).activate();
  assert(!entries.has(hq + "chunks/old.bin"));
  for (const scope of [base, hq]) assert(entries.has(scope + chunk));
});

test("a cold offline worker bypasses shell requests and coalesces cached reads", async () => {
  const entries = new Map();
  const first = worker(entries);
  assert.equal(await (await first.fetch(asset)).text(), "good");
  const cold = worker(entries);
  cold.offline = true;
  for (const path of ["", "index.html", "app.webmanifest", "favicon.png", "assets/index-a.js",
    "assets/index-b.css", "assets/opus.worker-a.js", "assets/movies/mv000/index.m3u8"]) {
    assert.equal(cold.fetch(path), undefined);
  }
  assert.deepEqual(cold.requests, []);
  const responses = await Promise.all([cold.fetch(asset), cold.fetch(asset)]);
  for (const res of responses) assert.equal(await res.text(), "good");
  assert.equal(cold.reads, 1);
  assert.equal(cold.requests.length, 0);
  const updated = worker(entries, base, "other");
  updated.offline = true;
  await assert.rejects(updated.fetch(asset), /revision mismatch/);
});

test("retry replaces same-size corruption only after a verified, shared refresh", async () => {
  const entries = new Map([[base + chunk, new Response("oops")]]);
  const sw = worker(entries);
  const read = async path => (await sw.fetch(path)).text();
  assert.equal(await read(asset), "oops");
  sw.bytes = "bad!";
  assert.equal((await sw.fetch(asset + "?wa2-retry=1")).status, 503);
  assert.equal(await read(asset), "oops");
  sw.bytes = "good";
  assert.deepEqual(await Promise.all([2, 3].map(n => read(asset + "?wa2-retry=" + n))), ["good", "good"]);
  assert.equal(await read(asset), "good");
  assert.deepEqual(sw.requests.slice(1), [[base + chunk, "reload"], [base + chunk, "reload"]]);
});

test("slashless scope uses the pinned cache, repairs mismatches and refreshes on activation", async () => {
  const url = base + "pack-index.json";
  const entries = new Map([[url, new Response("stale")]]);
  const sw = worker(entries, base.slice(0, -1));
  assert.equal(await (await sw.fetch(asset)).text(), "good");
  assert.deepEqual(sw.requests, [[url, "no-cache"], [base + chunk, "default"]]);
  const cold = worker(entries, base.slice(0, -1));
  assert.equal(await (await cold.fetch(asset)).text(), "good");
  assert.deepEqual(cold.requests, []);
  await cold.activate();
  assert.deepEqual(cold.requests, [[url, "no-cache"]]);
});

test("distinct misses share three download slots, including after a failure", async () => {
  const paths = Array.from({length: 8}, (_, i) => "assets/sys/" + i + ".png");
  const payload = JSON.stringify({
    ...JSON.parse(index), chunks: paths.map((_, i) => "chunks/" + i + ".bin"),
    chunkSizes: paths.map(() => 4), files: Object.fromEntries(paths.map((p,i) => [p,[i,0,4,0]])),
  });
  const sw = worker(new Map(), base, hash(payload), payload);
  let active = 0, peak = 0, calls = 0;
  sw.download = async () => {
    const id = ++calls;
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setImmediate(resolve));
    active--;
    if (id === 1) throw Error("offline");
    return "good";
  };
  const responses = await Promise.all([...paths,...paths].map(sw.fetch));
  assert.equal(peak, 3);
  assert.equal(calls, paths.length);
  assert.equal(responses.filter(r => r.status === 503).length, 2);
});
