export const PACK_CACHE_NAME = "wa2-pack-chunks-v1";

export type PackEncoding = 0 | 1;

export type PackFileTuple =
  | [chunkIdx: number, offset: number, length: number, mimeIdx: number]
  | [chunkIdx: number, offset: number, length: number, mimeIdx: number, enc: PackEncoding];

export interface PackIndex {
  version: 1;
  profile: string;
  chunkSizeMiB?: number;
  chunks: string[];
  chunkSizes: number[];
  mimes: string[];
  files: Record<string, PackFileTuple>;
}

export interface PackEntry {
  chunkUrl: string;
  chunkIdx: number;
  offset: number;
  length: number;
  mime: string;
  enc: PackEncoding;
}

export interface RangeSliceResult {
  status: 200 | 206 | 416;
  body: Uint8Array;
  headers: Record<string, string>;
}

export function normalizePackPath(pathname: string, scopePathname = "/"): string {
  const clean = pathname.split(/[?#]/, 1)[0];
  let rel = clean;
  const scope = scopePathname.endsWith("/") ? scopePathname : `${scopePathname}/`;
  if (scope !== "/" && rel.startsWith(scope)) rel = rel.slice(scope.length);
  else rel = rel.replace(/^(?:\.\/|\/)+/, "");
  try {
    return decodeURIComponent(rel);
  } catch {
    return rel;
  }
}

export function parsePackIndex(raw: unknown): PackIndex {
  if (!raw || typeof raw !== "object") throw new Error("Invalid pack-index.json");
  const obj = raw as Record<string, unknown>;
  if (
    obj.version !== 1 ||
    typeof obj.profile !== "string" ||
    !Array.isArray(obj.chunks) ||
    !Array.isArray(obj.mimes) ||
    !obj.files ||
    typeof obj.files !== "object"
  ) {
    throw new Error("Malformed pack-index.json schema");
  }
  const chunks = obj.chunks.map(String);
  const mimes = obj.mimes.map(String);
  const chunkSizes = Array.isArray(obj.chunkSizes)
    ? obj.chunkSizes.map((n) => Number(n))
    : chunks.map(() => 0);
  const files: Record<string, PackFileTuple> = {};
  for (const [key, value] of Object.entries(obj.files as Record<string, unknown>)) {
    if (!Array.isArray(value) || (value.length !== 4 && value.length !== 5)) {
      throw new Error(`Invalid pack tuple for ${key}`);
    }
    const encRaw = value.length === 5 ? Number(value[4]) : 0;
    if (encRaw !== 0 && encRaw !== 1) {
      throw new Error(`Invalid pack encoding for ${key}`);
    }
    const tuple: PackFileTuple =
      encRaw === 1
        ? [Number(value[0]), Number(value[1]), Number(value[2]), Number(value[3]), 1]
        : [Number(value[0]), Number(value[1]), Number(value[2]), Number(value[3])];
    if (
      tuple[0] < 0 ||
      tuple[0] >= chunks.length ||
      tuple[1] < 0 ||
      tuple[2] < 0 ||
      tuple[3] < 0 ||
      tuple[3] >= mimes.length
    ) {
      throw new Error(`Out-of-bounds pack tuple for ${key}`);
    }
    files[key] = tuple;
  }
  const chunkSizeMiB =
    typeof obj.chunkSizeMiB === "number" && Number.isFinite(obj.chunkSizeMiB) && obj.chunkSizeMiB > 0
      ? obj.chunkSizeMiB
      : undefined;
  return {
    version: 1,
    profile: obj.profile,
    ...(chunkSizeMiB !== undefined ? { chunkSizeMiB } : {}),
    chunks,
    chunkSizes,
    mimes,
    files,
  };
}

export function lookupPackEntry(index: PackIndex, relPath: string): PackEntry | null {
  const normalized = normalizePackPath(relPath);
  const tuple = index.files[normalized];
  if (!tuple) return null;
  const [chunkIdx, offset, length, mimeIdx, enc = 0] = tuple;
  return {
    chunkUrl: index.chunks[chunkIdx],
    chunkIdx,
    offset,
    length,
    mime: index.mimes[mimeIdx],
    enc: enc === 1 ? 1 : 0,
  };
}

export function parseByteRange(
  rangeHeader: string,
  totalLength: number,
): { start: number; end: number } | "invalid" {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
  if (!match || (!match[1] && !match[2])) return "invalid";
  if (totalLength <= 0) return "invalid";
  let start: number;
  let end: number;
  if (!match[1]) {
    const suffix = Number(match[2]);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return "invalid";
    start = Math.max(0, totalLength - suffix);
    end = totalLength - 1;
  } else {
    start = Number(match[1]);
    end = match[2] ? Math.min(totalLength - 1, Number(match[2])) : totalLength - 1;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= totalLength) {
      return "invalid";
    }
  }
  return { start, end };
}

/**
 * Slice a packed entry for raw HTTP wire responses (e.g. a Node or edge server).
 * For `enc === 1`, returns raw gzipped bytes with `Content-Encoding: gzip`;
 * synthetic Service Worker responses must instead stream through
 * `DecompressionStream("gzip")` and omit `Content-Encoding` / compressed `Content-Length`.
 */
export function sliceChunkRange(
  chunkBytes: Uint8Array,
  offset: number,
  length: number,
  mime: string,
  rangeHeader?: string | null,
  enc: PackEncoding = 0,
): RangeSliceResult {
  const fileSlice = chunkBytes.subarray(offset, offset + length);
  if (enc === 1) {
    // RFC 9110: never slice mid-gzip stream; return full 200 OK with Content-Encoding: gzip.
    return {
      status: 200,
      body: fileSlice,
      headers: {
        "Content-Type": mime,
        "Content-Length": String(length),
        "Content-Encoding": "gzip",
        Vary: "Accept-Encoding",
      },
    };
  }
  if (!rangeHeader) {
    return {
      status: 200,
      body: fileSlice,
      headers: {
        "Content-Type": mime,
        "Content-Length": String(length),
        "Accept-Ranges": "bytes",
      },
    };
  }
  const parsed = parseByteRange(rangeHeader, length);
  if (parsed === "invalid") {
    return {
      status: 416,
      body: new Uint8Array(0),
      headers: {
        "Content-Range": `bytes */${length}`,
      },
    };
  }
  const partial = fileSlice.subarray(parsed.start, parsed.end + 1);
  return {
    status: 206,
    body: partial,
    headers: {
      "Content-Type": mime,
      "Content-Length": String(partial.byteLength),
      "Content-Range": `bytes ${parsed.start}-${parsed.end}/${length}`,
      "Accept-Ranges": "bytes",
    },
  };
}

export async function ensurePackServiceWorker(swUrl = "./pack-sw.js", timeoutMs = 5000): Promise<boolean> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return false;
  try {
    const workers = navigator.serviceWorker;
    const scope = new URL("./", document.baseURI).href;
    const script = new URL(swUrl, document.baseURI).href;
    const registration = await workers.register(script, { scope });
    if (registration.scope !== scope) return false;
    const controlled = () =>
      workers.controller?.scriptURL === script && workers.controller === registration.active;
    if (controlled()) return true;
    return await new Promise<boolean>((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        workers.removeEventListener("controllerchange", onChange);
        resolve(controlled());
      };
      const onChange = () => {
        if (controlled()) finish();
      };
      const timer = setTimeout(finish, timeoutMs);
      workers.addEventListener("controllerchange", onChange);
      // Shift+Reload can leave an active worker without a controlled page.
      if (registration.active?.scriptURL === script) registration.active.postMessage({ type: "CLAIM" });
    });
  } catch {
    return false;
  }
}
