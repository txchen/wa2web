const CACHE_NAME = "wa2-pack-chunks-v1";
let activeDownloads = 0;
const waiting = [];
const reads = new Map();
const refreshes = new Map();
let cachedIndexPromise = null;

function scopeBase() {
  const scope = self.registration.scope;
  return scope.endsWith("/") ? scope : scope + "/";
}

function scopeUrl(rel) {
  return new URL(rel, scopeBase()).href;
}

function normalizeRelPath(pathname) {
  const scopePathname = new URL(scopeBase()).pathname;
  let rel = pathname.startsWith(scopePathname)
    ? pathname.slice(scopePathname.length)
    : pathname.replace(/^\/+/, "");
  try {
    rel = decodeURIComponent(rel);
  } catch {
    /* keep raw pathname if malformed percent-encoding */
  }
  return rel;
}

async function hashPrefix(bytes) {
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash, 0, 8), b => b.toString(16).padStart(2, "0")).join("");
}

async function readIndex(response) {
  const bytes = await response.arrayBuffer();
  if (await hashPrefix(bytes) !== self.PACK_INDEX_REVISION) throw new Error("Pack revision mismatch");
  const index = JSON.parse(new TextDecoder().decode(bytes));
  if (index.version !== 1 || !Array.isArray(index.chunks) || !Array.isArray(index.chunkSizes) ||
      !Array.isArray(index.mimes) || !index.files || typeof index.files !== "object") {
    throw new Error("Invalid pack index");
  }
  return index;
}

async function loadIndex(forceRefresh = false) {
  if (!forceRefresh && cachedIndexPromise) return cachedIndexPromise;
  const pending = (async () => {
    const url = scopeUrl("pack-index.json");
    const cache = await caches.open(CACHE_NAME).catch(() => null);
    if (cache && !forceRefresh) {
      try {
        const saved = await cache.match(url);
        if (saved) return await readIndex(saved);
      } catch { /* A stale or unreadable index needs a network refresh. */ }
    }
    try {
      const res = await fetch(url, { cache: "no-cache" });
      if (!res.ok) throw new Error(`pack-index.json HTTP ${res.status}`);
      const index = await readIndex(res.clone());
      if (cache) await cache.put(url, res).catch(() => {});
      return index;
    } catch (error) {
      const saved = await cache?.match(url);
      if (!saved) throw error;
      return readIndex(saved);
    }
  })();
  cachedIndexPromise = pending;
  try {
    return await pending;
  } catch (err) {
    if (cachedIndexPromise === pending) cachedIndexPromise = null;
    throw err;
  }
}

async function pruneStale() {
  const index = await loadIndex(true);
  const keep = new Set(index.chunks.map((c) => scopeUrl(c)));
  const cache = await caches.open(CACHE_NAME);
  const prefix = scopeUrl("chunks/");
  const keys = await cache.keys();
  for (const req of keys) {
    if (req.url.startsWith(prefix) && !keep.has(req.url)) await cache.delete(req);
  }
}

async function coalesce(pending, url, load) {
  if (pending.has(url)) return pending.get(url);
  const task = load();
  pending.set(url, task);
  try {
    return await task;
  } finally {
    pending.delete(url);
  }
}

function getChunkBlob(url, size, retry) {
  if (refreshes.has(url)) return refreshes.get(url);
  return coalesce(retry ? refreshes : reads, url, async () => {
    // An earlier cache miss must finish writing before the repair replaces it.
    if (retry) await reads.get(url)?.catch(() => {});
    const cache = await caches.open(CACHE_NAME).catch(() => null);
    if (!retry && cache) {
      const hit = await cache.match(url).catch(() => undefined);
      if (hit && !/text\/html/i.test(hit.headers.get("Content-Type"))) {
        const blob = await hit.blob();
        if (blob.size === size) return blob;
      }
    }
    if (activeDownloads >= 3) await new Promise(resolve => waiting.push(resolve));
    else activeDownloads++;
    try {
      return await download(cache, url, size, retry);
    } finally {
      // Hand the slot directly to the oldest queued request.
      if (waiting.length) waiting.shift()();
      else activeDownloads--;
    }
  });
}

async function download(cache, url, size, retry) {
  const res = await fetch(url, { cache: retry ? "reload" : "default" });
  if (!res.ok || /text\/html/i.test(res.headers.get("Content-Type"))) throw new Error("Invalid chunk response");
  const blob = await res.blob();
  if (blob.size !== size) throw new Error("Invalid chunk size");
  if (retry && url !== scopeUrl(`chunks/${await hashPrefix(await blob.arrayBuffer())}.bin`)) {
    throw new Error("Invalid chunk hash");
  }
  // Quota failures must not prevent playback of the downloaded bytes.
  if (cache) await cache.put(url, new Response(blob)).catch(() => {});
  return blob;
}

function parseRange(rangeHeader, totalLength) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
  if (!match || (!match[1] && !match[2]) || totalLength <= 0) return null;
  let start;
  let end;
  if (!match[1]) {
    const suffix = Number(match[2]);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return null;
    start = Math.max(0, totalLength - suffix);
    end = totalLength - 1;
  } else {
    start = Number(match[1]);
    end = match[2] ? Math.min(totalLength - 1, Number(match[2])) : totalLength - 1;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= totalLength) {
      return null;
    }
  }
  return { start, end };
}

async function serveFromPack(request, relPath, retry) {
  const index = await loadIndex();
  const tuple = index.files[relPath];
  if (!tuple) return fetch(request);

  const [chunkIdx, offset, length, mimeIdx, enc] = tuple;
  const isGzip = enc === 1;
  const chunkUrl = scopeUrl(index.chunks[chunkIdx]);
  const expectedSize = index.chunkSizes[chunkIdx];
  const mime = index.mimes[mimeIdx] || "application/octet-stream";

  let chunkBlob;
  try {
    chunkBlob = await getChunkBlob(chunkUrl, expectedSize, retry);
  } catch {
    return new Response("Pack chunk unavailable", { status: 503 });
  }

  const isHead = request.method === "HEAD";
  if (isGzip) {
    // Per Fetch Spec, synthetic SW Responses are not HTTP-content-decoded by the browser,
    // so decompress via DecompressionStream and omit Content-Encoding / compressed
    // Content-Length / Vary (Safari/WebKit and Fetch SRI expect decoded representation headers).
    // RFC 9110: never slice mid-gzip stream; Range requests also return the full 200 OK body.
    const body = isHead
      ? null
      : chunkBlob.slice(offset, offset + length).stream().pipeThrough(new DecompressionStream("gzip"));
    return new Response(body, {
      status: 200,
      headers: {
        "Content-Type": mime,
        "Cache-Control": "public, max-age=31536000, immutable",
      },
    });
  }

  const rangeHeader = request.headers.get("Range");

  if (rangeHeader) {
    const parsed = parseRange(rangeHeader, length);
    if (!parsed) {
      return new Response(null, {
        status: 416,
        headers: { "Content-Range": `bytes */${length}` },
      });
    }
    const slice = chunkBlob.slice(offset + parsed.start, offset + parsed.end + 1, mime);
    const partLen = parsed.end - parsed.start + 1;
    return new Response(isHead ? null : slice, {
      status: 206,
      headers: {
        "Content-Type": mime,
        "Content-Length": String(partLen),
        "Content-Range": `bytes ${parsed.start}-${parsed.end}/${length}`,
        "Accept-Ranges": "bytes",
        "Cache-Control": "public, max-age=31536000, immutable",
      },
    });
  }

  const slice = chunkBlob.slice(offset, offset + length, mime);
  return new Response(isHead ? null : slice, {
    status: 200,
    headers: {
      "Content-Type": mime,
      "Content-Length": String(length),
      "Accept-Ranges": "bytes",
      "Cache-Control": "public, max-age=31536000, immutable",
    },
  });
}

self.addEventListener("install", (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      await self.clients.claim();
      await pruneStale().catch(() => {});
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET" && request.method !== "HEAD") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  const scopePathname = new URL(scopeBase()).pathname;
  if (!url.pathname.startsWith(scopePathname)) return;

  const relPath = normalizeRelPath(url.pathname);
  if (!/^(?:data\/|manual\/|assets\/(?:audio|bgs|sprites|sys|title|fonts)\/|third-party-audio\.txt$|vorbis-worker-source\.zip$)/.test(relPath)) return;
  event.respondWith(serveFromPack(request, relPath, url.searchParams.has("wa2-retry")));
});

self.addEventListener("message", (event) => {
  if (event.data?.type === "CLAIM") {
    event.waitUntil(self.clients.claim());
  }
});
