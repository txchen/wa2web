/** 3-layer read-only completeness audit for public/ and dist/ against the live site. */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const LIVE_BASE = process.env.WA2_LIVE_URL || "https://white-album-2-web.pages.dev/";
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PUBLIC_DIR = join(REPO_ROOT, "public");
const DIST_DIR = join(REPO_ROOT, "dist");

function walkFiles(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, out);
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

async function fetchJson(url) {
  const res = await fetch(url, { cache: "no-cache", signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.json();
}

async function existsOnLive(relPath) {
  const url = LIVE_BASE + relPath.split("/").map(encodeURIComponent).join("/");
  const res = await fetch(url, { cache: "no-cache", signal: AbortSignal.timeout(15000) });
  if (!res.ok) return false;
  const buf = Buffer.from(await res.arrayBuffer());
  const head = buf.subarray(0, 512).toString("utf8").trimStart().toLowerCase();
  return !(head.startsWith("<!doctype html") && head.includes("wa2-build"));
}

function setDiff(a, b) {
  const out = [];
  for (const item of a) if (!b.has(item)) out.push(item);
  return out.sort();
}

/** Layer 1: Static code & HTML asset path audit. */
function runLayer1() {
  console.log("=== LAYER 1: Static Code & HTML Asset Path Audit ===");
  const codeFiles = [
    ...walkFiles(join(REPO_ROOT, "src")),
    join(REPO_ROOT, "index.html"),
    join(REPO_ROOT, "vite.config.ts"),
    join(PUBLIC_DIR, "sw.js"),
  ];
  const explicitPaths = new Set();
  const dynamicFamilies = new Set();

  // Match quoted paths starting with known asset/data/manual/film/root prefixes.
  const quotedPathRe = /["'`](?:\.?\/)?((?:assets|data|manual|film)\/[A-Za-z0-9_./%\u3000-\u9fff-]+\.[a-z0-9]{2,5}|favicon\.png|app\.webmanifest|sw\.js|third-party-audio\.txt|vorbis-worker-source\.zip)["'`]/gi;
  const buildGeneratedRe = /^(?:data\/(?:media-|manifest-)|assets\/(?:save-previews|entry-previews)\/)/;

  for (const file of codeFiles) {
    const text = readFileSync(file, "utf8");
    for (const match of text.matchAll(quotedPathRe)) {
      const p = match[1];
      if (p.includes("${") || p.includes("..")) continue;
      if (buildGeneratedRe.test(p)) continue;
      // Exclude runtime-generated placeholder URLs like film/foo.mp4 (served by SW from film/index.json).
      if (/^film\/[^/]+\.mp4$/i.test(p)) {
        dynamicFamilies.add("film/<name>.mp4 (SW virtual stream from public/film/<name>/<n>.bin)");
        continue;
      }
      explicitPaths.add(p);
    }
    if (/assets\/bgs\//.test(text)) dynamicFamilies.add("assets/bgs/{bak,ic_bak,ic,root,patch}/*.png");
    if (/assets\/sprites\//.test(text)) dynamicFamilies.add("assets/sprites/{ic,root}/*.png");
    if (/assets\/audio\/bgm\//.test(text)) dynamicFamilies.add("assets/audio/bgm/{ic,root}/bgm*.ogg");
    if (/assets\/audio\/se\//.test(text)) dynamicFamilies.add("assets/audio/se/{ic,root}/se*.ogg");
    if (/assets\/audio\/voice\//.test(text)) dynamicFamilies.add("assets/audio/voice/{ic,root}/v*.ogg");
    if (/assets\/movies\//.test(text)) dynamicFamilies.add("assets/movies/*.mp4");
    if (/assets\/fonts\//.test(text)) dynamicFamilies.add("assets/fonts/*.png");
    if (/data\/scripts\//.test(text)) dynamicFamilies.add("data/scripts/{ic,root,root_jp}/*.txt");
    if (/data\/scenario\//.test(text)) dynamicFamilies.add("data/scenario/*.json");
    if (/manual\//.test(text)) dynamicFamilies.add("manual/*.htm & manual/image/*");
    if (/film\/index\.json/.test(text)) dynamicFamilies.add("film/index.json & film/<name>/<n>.bin");
  }

  // Scan public/manual/*.htm for all local src/href/background references.
  const manualDir = join(PUBLIC_DIR, "manual");
  for (const file of readdirSync(manualDir).filter(f => f.endsWith(".htm")).sort()) {
    const html = readFileSync(join(manualDir, file), "utf8");
    for (const match of html.matchAll(/(?:src|href|background)\s*=\s*["']([^"'#?]+)["']/gi)) {
      const ref = match[1].trim();
      if (!ref || /^(?:https?:|mailto:|javascript:|data:|\/)/i.test(ref)) continue;
      explicitPaths.add(normalize(join("manual", ref)).replace(/\\/g, "/"));
    }
  }

  const missing = [];
  for (const p of [...explicitPaths].sort()) {
    const local = p === "index.html" ? join(REPO_ROOT, p) : join(PUBLIC_DIR, p);
    if (!existsSync(local)) missing.push(p);
  }

  console.log(`Scanned ${codeFiles.length} code/config files + manual/*.htm`);
  console.log(`Explicit static paths verified: ${explicitPaths.size}, missing: ${missing.length}`);
  if (missing.length) console.log("  MISSING:", missing);
  console.log(`Dynamic path families covered (${dynamicFamilies.size}):`);
  for (const fam of [...dynamicFamilies].sort()) console.log(`  - ${fam}`);
  return { explicitCount: explicitPaths.size, missing, dynamicFamilies: dynamicFamilies.size };
}

/** Layer 2: Live vs Local dist/ bidirectional manifest & media-index diff. */
async function runLayer2() {
  console.log("\n=== LAYER 2: Live vs Local dist/ Bidirectional Diff ===");
  if (!existsSync(join(DIST_DIR, "data/manifest.json"))) {
    throw new Error("dist/data/manifest.json not found. Run `npm run build` first.");
  }

  const [liveManifest, liveFilm] = await Promise.all([
    fetchJson(LIVE_BASE + "data/manifest.json"),
    fetchJson(LIVE_BASE + "film/index.json"),
  ]);
  const localManifest = JSON.parse(readFileSync(join(DIST_DIR, "data/manifest.json"), "utf8"));
  const localFilm = JSON.parse(readFileSync(join(DIST_DIR, "film/index.json"), "utf8"));

  // 1. integrity
  const liveIntKeys = new Set(Object.keys(liveManifest.integrity));
  const localIntKeys = new Set(Object.keys(localManifest.integrity));
  const intOnlyLive = setDiff(liveIntKeys, localIntKeys);
  const intOnlyLocal = setDiff(localIntKeys, liveIntKeys);
  const intHashDiffs = [...liveIntKeys].filter(k => localIntKeys.has(k) && liveManifest.integrity[k] !== localManifest.integrity[k]);
  console.log(`integrity: live=${liveIntKeys.size} local=${localIntKeys.size} keyDiff=${intOnlyLive.length + intOnlyLocal.length} hashDiff=${intHashDiffs.length}`);

  // 2. voicePacks.revisions
  const vpDiffs = [];
  for (const scope of ["ic", "root"]) {
    const a = liveManifest.voicePacks.revisions[scope];
    const b = localManifest.voicePacks.revisions[scope];
    if (a.length !== b.length || a.some((v, i) => v !== b[i])) vpDiffs.push(scope);
    console.log(`voicePacks.revisions.${scope}: live=${a.length} local=${b.length} exactMatch=${!vpDiffs.includes(scope)}`);
  }

  // 3. audioAliases, pcmEffects, pcmStreams
  const aliasLive = Object.entries(liveManifest.audioAliases);
  const aliasLocal = Object.entries(localManifest.audioAliases);
  const aliasExact = aliasLive.length === aliasLocal.length &&
    aliasLive.every(([k, v]) => localManifest.audioAliases[k] === v);
  console.log(`audioAliases: live=${aliasLive.length} local=${aliasLocal.length} exactMatch=${aliasExact}`);

  const pcmLive = new Set(liveManifest.pcmEffects);
  const pcmLocal = new Set(localManifest.pcmEffects);
  const pcmDiff = setDiff(pcmLive, pcmLocal).length + setDiff(pcmLocal, pcmLive).length;
  console.log(`pcmEffects: live=${pcmLive.size} local=${pcmLocal.size} setDiff=${pcmDiff}`);

  const streamLiveKeys = new Set(Object.keys(liveManifest.pcmStreams));
  const streamLocalKeys = new Set(Object.keys(localManifest.pcmStreams));
  const streamKeyDiff = setDiff(streamLiveKeys, streamLocalKeys).length + setDiff(streamLocalKeys, streamLiveKeys).length;
  const streamExact = streamKeyDiff === 0 && [...streamLiveKeys].every(k =>
    JSON.stringify(liveManifest.pcmStreams[k]) === JSON.stringify(localManifest.pcmStreams[k]));
  console.log(`pcmStreams: live=${streamLiveKeys.size} local=${streamLocalKeys.size} keyDiff=${streamKeyDiff} exactSpecMatch=${streamExact}`);

  // 4. All 10 mediaIndexes sections
  const liveSections = new Set(Object.keys(liveManifest.mediaIndexes));
  const localSections = new Set(Object.keys(localManifest.mediaIndexes));
  console.log(`mediaIndexes sections: live=${liveSections.size} local=${localSections.size} sectionDiff=${setDiff(liveSections, localSections).length + setDiff(localSections, liveSections).length}`);

  const sectionResults = [];
  for (const section of [...liveSections].sort()) {
    const liveIdx = await fetchJson(`${LIVE_BASE}data/media-${liveManifest.mediaIndexes[section]}.json`);
    const localIdx = JSON.parse(readFileSync(join(DIST_DIR, `data/media-${localManifest.mediaIndexes[section]}.json`), "utf8"));
    const liveKeys = new Set(Object.keys(liveIdx));
    const localKeys = new Set(Object.keys(localIdx));
    const onlyLive = setDiff(liveKeys, localKeys);
    const onlyLocal = setDiff(localKeys, liveKeys);
    let exactHash = 0;
    const hashDiffs = [];
    for (const k of liveKeys) {
      if (!localKeys.has(k)) continue;
      if (liveIdx[k] === localIdx[k]) exactHash++;
      else hashDiffs.push(k);
    }
    sectionResults.push({ section, live: liveKeys.size, local: localKeys.size, onlyLive, onlyLocal, exactHash, hashDiffs });
    console.log(
      `  [${section}] live=${liveKeys.size} local=${localKeys.size} onlyLive=${onlyLive.length} onlyLocal=${onlyLocal.length} exactSHA256=${exactHash}/${liveKeys.size} hashDiff=${hashDiffs.length}`
    );
    if (onlyLive.length) console.log(`    onlyLive sample:`, onlyLive.slice(0, 5));
    if (onlyLocal.length) console.log(`    onlyLocal sample:`, onlyLocal.slice(0, 5));
    if (hashDiffs.length) console.log(`    hashDiff sample:`, hashDiffs.slice(0, 5));
  }

  // 5. film/index.json
  const liveFilmKeys = Object.keys(liveFilm).sort();
  const localFilmKeys = Object.keys(localFilm).sort();
  const filmExact = liveFilmKeys.length === localFilmKeys.length &&
    liveFilmKeys.every(id => JSON.stringify(liveFilm[id]) === JSON.stringify(localFilm[id]));
  console.log(`film/index.json: live=${liveFilmKeys.length} local=${localFilmKeys.length} exactMatch=${filmExact}`);

  return { intHashDiffs, vpDiffs, aliasExact, pcmDiff, streamKeyDiff, sectionResults, filmExact };
}

/** Layer 3: Manifest & all-scenario reverse reference check. */
async function runLayer3() {
  console.log("\n=== LAYER 3: Manifest & All-Scenario Reverse Reference Check ===");
  const m = JSON.parse(readFileSync(join(PUBLIC_DIR, "data/manifest.json"), "utf8"));

  // Part A: Every resource registered in public/data/manifest.json exists and is non-empty.
  let manifestChecked = 0;
  const manifestMissing = [];
  const checkPublic = rel => {
    manifestChecked++;
    const full = join(PUBLIC_DIR, rel);
    if (!existsSync(full) || statSync(full).size === 0) manifestMissing.push(rel);
  };

  for (const [scope, ids] of Object.entries(m.scripts)) {
    for (const id of ids) checkPublic(`data/scripts/${scope}/${id}.txt`);
  }
  for (const id of m.scripts.root) checkPublic(`data/scenario/${id}.json`);
  for (const rel of Object.values(m.movies)) if (rel) checkPublic(rel);
  for (const [scope, names] of Object.entries(m.sprites)) {
    for (const name of names) checkPublic(`assets/sprites/${scope}/${name}.png`);
  }
  for (const [scope, names] of Object.entries(m.bgs)) {
    for (const name of names) checkPublic(`assets/bgs/${scope}/${name}.png`);
  }
  for (const [scope, tracks] of Object.entries(m.sound.bgm)) {
    for (const files of Object.values(tracks)) {
      for (const stem of files) checkPublic(`assets/audio/bgm/${scope}/${stem}.ogg`);
    }
  }
  for (const [scope, effects] of Object.entries(m.sound.se)) {
    for (const stem of Object.values(effects)) checkPublic(`assets/audio/se/${scope}/${stem}.ogg`);
  }
  if (m.sound.sample) checkPublic(`assets/audio/voice/${m.sound.sample}.ogg`);
  console.log(`Manifest-registered resources: checked=${manifestChecked}, missing=${manifestMissing.length}`);
  if (manifestMissing.length) console.log("  MISSING:", manifestMissing.slice(0, 10));

  // Part B: Reverse-check every op across all scenario/*.json files.
  const icScripts = new Set(m.scripts.ic ?? []);
  const bgMaps = Object.fromEntries(Object.entries(m.bgs).map(([sc, list]) => [sc, new Map(list.map(n => [n.toLowerCase(), n]))]));
  const sprMaps = Object.fromEntries(Object.entries(m.sprites).map(([sc, list]) => [sc, new Map(list.map(n => [n.toLowerCase(), n]))]));

  function resolveBg(scope, name) {
    if (/^tv\d+$/i.test(name)) return null;
    const scopeOrder = scope === "ic" ? ["ic", "root"] : ["root", "ic"];
    const order = /^b\d+$/i.test(name) ? ["bak", "ic_bak"]
      : /^[vh]\d+$/i.test(name) ? ["patch", "root", "ic"]
      : ["patch", ...scopeOrder];
    const lower = name.toLowerCase();
    for (const sc of order) {
      const hit = bgMaps[sc]?.get(lower);
      if (hit) return `assets/bgs/${sc}/${hit}.png`;
    }
    return null;
  }

  function resolveSprite(name) {
    const stem = name.replace(/\.tga$/i, "").toLowerCase();
    for (const sc of ["root", "ic"]) {
      const hit = sprMaps[sc]?.get(stem);
      if (hit) return `assets/sprites/${sc}/${hit}.png`;
    }
    return null;
  }

  function resolveBgm(scope, track) {
    const order = scope === "ic" ? ["ic", "root"] : ["root", "ic"];
    for (const sc of order) {
      const names = m.sound.bgm[sc]?.[track];
      if (names) return names.map(n => `assets/audio/bgm/${sc}/${n}.ogg`);
    }
    return null;
  }

  function resolveSe(scope, id) {
    const order = scope === "ic" ? ["ic", "root"] : ["root", "ic"];
    for (const sc of order) {
      const name = m.sound.se[sc]?.[id];
      if (name) return `assets/audio/se/${sc}/${name}.ogg`;
    }
    return null;
  }

  function resolveMovie(id) {
    const key = String(id * 10).padStart(3, "0");
    return m.movies[key] || m.movies["ic" + key] || null;
  }

  const refCounts = { bg: 0, sprite: 0, bgm: 0, se: 0, voice: 0, movie: 0 };
  const unresolved = new Map(); // key -> { kind, ref, scene, sampleCandidate }

  const scenarioDir = join(PUBLIC_DIR, "data/scenario");
  const scenarioFiles = readdirSync(scenarioDir).filter(f => f.endsWith(".json")).sort();
  for (const file of scenarioFiles) {
    const sceneId = file.slice(0, -5);
    const scope = icScripts.has(sceneId) ? "ic" : "root";
    const { ops } = JSON.parse(readFileSync(join(scenarioDir, file), "utf8"));
    for (const op of ops) {
      if (op.t === "movie") {
        refCounts.movie++;
        const rel = resolveMovie(op.id);
        if (!rel || !existsSync(join(PUBLIC_DIR, rel))) {
          unresolved.set(`movie:${op.id}`, { kind: "movie", ref: String(op.id), scene: sceneId, candidate: rel || `assets/movies/mv${String(op.id).padStart(3, "0")}.mp4` });
        }
        continue;
      }
      const rec = op.rec;
      if (!rec) continue;
      if (rec.ev === "img") {
        for (const list of [rec.stems, rec.alternateStems]) {
          if (!Array.isArray(list) || !list.length) continue;
          refCounts.bg++;
          const resolved = list.map(s => resolveBg(scope, s)).find(Boolean);
          if (!resolved || !existsSync(join(PUBLIC_DIR, resolved))) {
            const key = `bg:${scope}:${list.join("|")}`;
            if (!unresolved.has(key)) unresolved.set(key, { kind: "bg", ref: list.join("|"), scene: sceneId, candidate: `assets/bgs/${scope}/${list[0]}.png` });
          }
        }
      } else if (rec.ev === "spr" && rec.file) {
        refCounts.sprite++;
        const rel = resolveSprite(rec.file);
        if (!rel || !existsSync(join(PUBLIC_DIR, rel))) {
          const key = `spr:${rec.file}`;
          if (!unresolved.has(key)) unresolved.set(key, { kind: "sprite", ref: rec.file, scene: sceneId, candidate: `assets/sprites/root/${rec.file.replace(/\.tga$/i, "")}.png` });
        }
      } else if (rec.ev === "bgm" && rec.track !== undefined) {
        refCounts.bgm++;
        const rels = resolveBgm(scope, rec.track);
        if (!rels || rels.some(r => !existsSync(join(PUBLIC_DIR, r)))) {
          const key = `bgm:${scope}:${rec.track}`;
          if (!unresolved.has(key)) unresolved.set(key, { kind: "bgm", ref: String(rec.track), scene: sceneId, candidate: rels?.[0] || null });
        }
      } else if ((rec.ev === "se" || rec.ev === "seCh") && rec.id !== undefined) {
        refCounts.se++;
        const rel = resolveSe(scope, rec.id);
        if (!rel || !existsSync(join(PUBLIC_DIR, rel))) {
          const key = `se:${scope}:${rec.id}`;
          if (!unresolved.has(key)) unresolved.set(key, { kind: "se", ref: String(rec.id), scene: sceneId, candidate: rel || null });
        }
      } else if (rec.ev === "voice" && rec.clip) {
        refCounts.voice++;
        const rel = `assets/audio/voice/${rec.clip}.ogg`;
        if (!existsSync(join(PUBLIC_DIR, rel))) {
          const key = `voice:${rec.clip}`;
          if (!unresolved.has(key)) unresolved.set(key, { kind: "voice", ref: rec.clip, scene: sceneId, candidate: rel });
        }
      }
    }
  }

  const totalRefs = Object.values(refCounts).reduce((a, b) => a + b, 0);
  console.log(`Scenario ops scanned (${scenarioFiles.length} scenes): ${totalRefs} total refs`, refCounts);
  console.log(`Unresolved unique refs: ${unresolved.size}`);
  for (const item of unresolved.values()) {
    const liveExists = item.candidate ? await existsOnLive(item.candidate) : false;
    console.log(`  UNRESOLVED [${item.kind}] ref=${item.ref} (e.g. scene ${item.scene}) liveExists=${liveExists}`);
  }
  return { manifestChecked, manifestMissing, refCounts, totalRefs, unresolved: [...unresolved.values()] };
}

async function main() {
  const l1 = runLayer1();
  const l2 = await runLayer2();
  const l3 = await runLayer3();

  const hardFailures = [];
  if (l1.missing.length) hardFailures.push(`Layer 1 missing paths: ${l1.missing.length}`);
  if (l2.intHashDiffs.length) hardFailures.push(`Layer 2 integrity hash diffs: ${l2.intHashDiffs.length}`);
  if (l2.vpDiffs.length) hardFailures.push(`Layer 2 voicePacks revision diffs: ${l2.vpDiffs.join(",")}`);
  if (!l2.aliasExact) hardFailures.push("Layer 2 audioAliases mismatch");
  if (l2.pcmDiff) hardFailures.push(`Layer 2 pcmEffects diff: ${l2.pcmDiff}`);
  if (l2.streamKeyDiff) hardFailures.push(`Layer 2 pcmStreams key diff: ${l2.streamKeyDiff}`);
  if (!l2.filmExact) hardFailures.push("Layer 2 film/index.json mismatch");
  for (const s of l2.sectionResults) {
    if (s.onlyLive.length || s.onlyLocal.length) {
      hardFailures.push(`Layer 2 mediaIndexes[${s.section}] path set diff: onlyLive=${s.onlyLive.length}, onlyLocal=${s.onlyLocal.length}`);
    }
  }
  if (l3.manifestMissing.length) hardFailures.push(`Layer 3 manifest missing: ${l3.manifestMissing.length}`);

  console.log("\n=== AUDIT SUMMARY ===");
  if (hardFailures.length) {
    console.error("FAILURES:", hardFailures);
    process.exit(1);
  }
  console.log("ALL 3 LAYERS PASSED (0 missing source assets, 0 live-vs-local path set diffs)");
}

main().catch(err => {
  console.error("Audit error:", err);
  process.exit(1);
});
