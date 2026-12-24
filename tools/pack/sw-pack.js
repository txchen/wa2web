const CACHE_NAME = "wa2-pack-chunks-v1";
const inFlightChunks = new Map();
let cachedIndexPromise = null;

function scopeUrl(rel) {
  return new URL(rel, self.registration.scope).href;
}

function normalizeRelPath(pathname) {
  const scopePathname = new URL(self.registration.scope).pathname;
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

async function loadIndex(forceRefresh = false) {
  if (!forceRefresh && cachedIndexPromise) return cachedIndexPromise;
  const pending = (async () => {
    const res = await fetch(scopeUrl("pack-index.json"), { cache: "no-cache" });
    if (!res.ok) throw new Error(`pack-index.json HTTP ${res.status}`);
    return res.json();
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
  const keys = await cache.keys();
  for (const req of keys) {
    if (!keep.has(req.url)) await cache.delete(req);
  }
}

async function getChunkBlob(chunkUrl, expectedSize) {
  const cache = await caches.open(CACHE_NAME).catch(() => null);
  if (cache) {
    const hit = await cache.match(chunkUrl).catch(() => undefined);
    if (hit) {
      const ct = hit.headers.get("Content-Type") || "";
      const blob = await hit.blob();
      if (!ct.includes("text/html") && !(expectedSize > 0 && blob.size !== expectedSize)) {
        return blob;
      }
      await cache.delete(chunkUrl).catch(() => {});
    }
  }

  let pending = inFlightChunks.get(chunkUrl);
  if (!pending) {
    pending = (async () => {
      const res = await fetch(chunkUrl);
      if (!res.ok) throw new Error(`Chunk fetch failed (${res.status}): ${chunkUrl}`);
      const ct = res.headers.get("Content-Type") || "";
      if (ct.includes("text/html")) throw new Error(`Unexpected HTML response for chunk: ${chunkUrl}`);
      const blob = await res.blob();
      if (expectedSize > 0 && blob.size !== expectedSize) {
        throw new Error(`Truncated chunk ${chunkUrl}: got ${blob.size}, expected ${expectedSize}`);
      }
      if (cache) {
        // Best-effort CacheStorage write: QuotaExceededError in Safari/mobile/Incognito
        // must not fail playback when the freshly fetched bytes are already in hand.
        await cache
          .put(
            chunkUrl,
            new Response(blob, {
              status: 200,
              headers: {
                "Content-Type": "application/octet-stream",
                "Content-Length": String(blob.size),
              },
            }),
          )
          .catch(() => {});
      }
      return blob;
    })();
    inFlightChunks.set(chunkUrl, pending);
    pending.finally(() => {
      if (inFlightChunks.get(chunkUrl) === pending) inFlightChunks.delete(chunkUrl);
    });
  }
  return pending;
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

async function serveFromPack(request, relPath) {
  const index = await loadIndex();
  const tuple = index.files[relPath];
  if (!tuple) return fetch(request);

  const [chunkIdx, offset, length, mimeIdx, enc] = tuple;
  const isGzip = enc === 1;
  const chunkUrl = scopeUrl(index.chunks[chunkIdx]);
  const expectedSize = Array.isArray(index.chunkSizes) ? Number(index.chunkSizes[chunkIdx] || 0) : 0;
  const mime = index.mimes[mimeIdx] || "application/octet-stream";

  let chunkBlob;
  try {
    chunkBlob = await getChunkBlob(chunkUrl, expectedSize);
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
  const scopePathname = new URL(self.registration.scope).pathname;
  if (!url.pathname.startsWith(scopePathname)) return;

  const relPath = normalizeRelPath(url.pathname);
  // Lazy HLS movies always stream directly over HTTP without chunk caching.
  if (relPath.startsWith("assets/movies/")) return;
  if (
    !relPath ||
    relPath === "pack-index.json" ||
    relPath === "pack-sw.js" ||
    relPath.startsWith("chunks/")
  ) {
    return;
  }

  event.respondWith(serveFromPack(request, relPath));
});

self.addEventListener("message", (event) => {
  if (event.data?.type === "CLAIM") {
    event.waitUntil(self.clients.claim());
  }
});
