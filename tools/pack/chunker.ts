import { createHash } from "node:crypto";
import { extname } from "node:path";
import { gzipSync } from "node:zlib";
import type { PackEncoding, PackFileTuple, PackIndex } from "../../src/output/io/packReader.ts";
import type { ChunkGroup, ChunkSummary } from "./types.ts";

const COMPRESSIBLE_EXTENSIONS = new Set([
  ".json",
  ".txt",
  ".html",
  ".htm",
  ".css",
  ".js",
  ".svg",
  ".xml",
  ".map",
  ".webmanifest",
]);

export function isCompressibleAsset(relPath: string): boolean {
  return COMPRESSIBLE_EXTENSIONS.has(extname(relPath).toLowerCase());
}

export interface PackInputItem {
  relPath: string;
  category: string;
  chunkGroup: ChunkGroup;
  dedupKey: string;
  mime: string;
  bytes: Uint8Array;
}

export interface PackedChunkData {
  file: string;
  group: ChunkGroup;
  bytes: Uint8Array;
  rawBytes: number;
  uniqueEntries: number;
  logicalFiles: number;
  gzipEntries: number;
}

export interface GzipStats {
  entries: number;
  rawBytes: number;
  packedBytes: number;
  savedBytes: number;
}

export interface CategoryPackStats {
  packedBytes: number;
  gzipEntries: number;
  gzipRawBytes: number;
  gzipPackedBytes: number;
}

export interface PackChunksOutput {
  index: PackIndex;
  chunks: PackedChunkData[];
  summaries: ChunkSummary[];
  dedupAliases: number;
  gzip: GzipStats;
  categoryStats: Record<string, CategoryPackStats>;
}

const CATEGORY_ORDER: Record<string, number> = {
  bgs: 1,
  sprites: 2,
  bgm: 3,
  se: 4,
  voice: 5,
  fonts: 6,
  data: 10,
  manual: 11,
  shell: 12,
};

function compareItems(a: PackInputItem, b: PackInputItem): number {
  const catDiff = (CATEGORY_ORDER[a.category] ?? 99) - (CATEGORY_ORDER[b.category] ?? 99);
  if (catDiff !== 0) return catDiff;
  return a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0;
}

/**
 * Deterministically pack logical files into immutable content-addressed chunks.
 * Stable media ("media") and volatile scripts/data ("volatile") are never mixed
 * in the same chunk so updating code/metadata never invalidates media chunk hashes.
 */
export function packIntoChunks(
  items: readonly PackInputItem[],
  options: {
    profile: string;
    chunkSizeBytes: number;
    dedupByHash: boolean;
  },
): PackChunksOutput {
  const sorted = [...items].sort(compareItems);
  const mimes: string[] = [];
  const mimeMap = new Map<string, number>();
  const getMimeIdx = (mime: string): number => {
    let idx = mimeMap.get(mime);
    if (idx === undefined) {
      idx = mimes.length;
      mimes.push(mime);
      mimeMap.set(mime, idx);
    }
    return idx;
  };

  const chunks: PackedChunkData[] = [];
  const files: Record<string, PackFileTuple> = {};
  let dedupAliases = 0;
  let gzipEntriesTotal = 0;
  let gzipRawBytesTotal = 0;
  let gzipPackedBytesTotal = 0;
  const categoryStats: Record<string, CategoryPackStats> = {};
  const ensureCat = (cat: string): CategoryPackStats => {
    let s = categoryStats[cat];
    if (!s) {
      s = { packedBytes: 0, gzipEntries: 0, gzipRawBytes: 0, gzipPackedBytes: 0 };
      categoryStats[cat] = s;
    }
    return s;
  };

  for (const group of ["boot", "media", "volatile"] as const) {
    const limit = group === "boot" ? Math.min(4 * 1024 * 1024, options.chunkSizeBytes) : options.chunkSizeBytes;
    const groupItems = sorted.filter((item) => item.chunkGroup === group);
    if (!groupItems.length) continue;

    // A visit to the title alone should not pull down prologue music.
    if (group === "boot") {
      groupItems.sort((a,b) => Number(a.relPath.startsWith("assets/audio/")) - Number(b.relPath.startsWith("assets/audio/")));
    }

    // Deduplicate within each chunk group so volatile metadata never accidentally aliases media.
    const seenByKey = new Map<
      string,
      { chunkIdx: number; offset: number; length: number; mimeIdx: number; enc: PackEncoding }
    >();

    interface PendingChunk {
      parts: Uint8Array[];
      size: number;
      rawBytes: number;
      uniqueEntries: number;
      logicalFiles: number;
      gzipEntries: number;
      entries: Array<{
        relPath: string;
        dedupKey: string;
        offset: number;
        length: number;
        mimeIdx: number;
        enc: PackEncoding;
      }>;
    }

    const pendingChunks: PendingChunk[] = [];
    let current: PendingChunk | null = null;

    const flushCurrent = () => {
      if (!current) return;
      pendingChunks.push(current);
      current = null;
    };

    const firstAudio = group === "boot" && groupItems.find(item => item.relPath.startsWith("assets/audio/"));
    for (const item of groupItems) {
      if (item === firstAudio) flushCurrent();
      const mimeIdx = getMimeIdx(item.mime);
      const compressible = isCompressibleAsset(item.relPath);
      const dedupLookup = options.dedupByHash ? `${item.dedupKey}|${mimeIdx}|${compressible ? 1 : 0}` : "";
      if (options.dedupByHash) {
        const existing = seenByKey.get(dedupLookup);
        if (existing) {
          files[item.relPath] =
            existing.enc === 1
              ? [existing.chunkIdx, existing.offset, existing.length, existing.mimeIdx, 1]
              : [existing.chunkIdx, existing.offset, existing.length, existing.mimeIdx];
          const targetLocalIdx = existing.chunkIdx - chunks.length;
          if (targetLocalIdx >= 0 && targetLocalIdx < pendingChunks.length) {
            pendingChunks[targetLocalIdx].logicalFiles++;
          } else if (current) {
            current.logicalFiles++;
          }
          dedupAliases++;
          continue;
        }
      }

      let storedBytes = item.bytes;
      let enc: PackEncoding = 0;
      if (compressible) {
        const gz = gzipSync(item.bytes, { level: 9 });
        if (gz.byteLength < item.bytes.byteLength) {
          storedBytes = gz;
          enc = 1;
        }
      }

      const catStat = ensureCat(item.category);
      catStat.packedBytes += storedBytes.byteLength;
      if (enc === 1) {
        catStat.gzipEntries++;
        catStat.gzipRawBytes += item.bytes.byteLength;
        catStat.gzipPackedBytes += storedBytes.byteLength;
        gzipEntriesTotal++;
        gzipRawBytesTotal += item.bytes.byteLength;
        gzipPackedBytesTotal += storedBytes.byteLength;
      }

      if (current && current.size > 0 && current.size + storedBytes.byteLength > limit) {
        flushCurrent();
      }
      if (!current) {
        current = {
          parts: [],
          size: 0,
          rawBytes: 0,
          uniqueEntries: 0,
          logicalFiles: 0,
          gzipEntries: 0,
          entries: [],
        };
      }

      const chunkIdx = chunks.length + pendingChunks.length;
      const offset = current.size;
      const length = storedBytes.byteLength;
      current.parts.push(storedBytes);
      current.size += length;
      current.rawBytes += item.bytes.byteLength;
      current.uniqueEntries++;
      current.logicalFiles++;
      if (enc === 1) current.gzipEntries++;
      current.entries.push({ relPath: item.relPath, dedupKey: dedupLookup, offset, length, mimeIdx, enc });

      files[item.relPath] =
        enc === 1 ? [chunkIdx, offset, length, mimeIdx, 1] : [chunkIdx, offset, length, mimeIdx];
      if (options.dedupByHash) {
        seenByKey.set(dedupLookup, { chunkIdx, offset, length, mimeIdx, enc });
      }
    }
    flushCurrent();

    for (const pending of pendingChunks) {
      const merged = Buffer.concat(pending.parts, pending.size);
      const hash = createHash("sha256").update(merged).digest("hex").slice(0, 16);
      const file = `chunks/${hash}.bin`;
      chunks.push({
        file,
        group,
        bytes: merged,
        rawBytes: pending.rawBytes,
        uniqueEntries: pending.uniqueEntries,
        logicalFiles: pending.logicalFiles,
        gzipEntries: pending.gzipEntries,
      });
    }
  }

  const index: PackIndex = {
    version: 1,
    profile: options.profile,
    chunkSizeMiB: Math.round((options.chunkSizeBytes / (1024 * 1024)) * 100) / 100,
    chunks: chunks.map((c) => c.file),
    chunkSizes: chunks.map((c) => c.bytes.byteLength),
    mimes,
    files,
  };

  const summaries: ChunkSummary[] = chunks.map((c) => ({
    file: c.file,
    group: c.group,
    bytes: c.bytes.byteLength,
    rawBytes: c.rawBytes,
    uniqueEntries: c.uniqueEntries,
    logicalFiles: c.logicalFiles,
    gzipEntries: c.gzipEntries,
  }));

  const gzip: GzipStats = {
    entries: gzipEntriesTotal,
    rawBytes: gzipRawBytesTotal,
    packedBytes: gzipPackedBytesTotal,
    savedBytes: gzipRawBytesTotal - gzipPackedBytesTotal,
  };

  return { index, chunks, summaries, dedupAliases, gzip, categoryStats };
}
