import { createHash } from "node:crypto";
import type { PackFileTuple, PackIndex } from "../../src/output/io/packReader.ts";
import type { ChunkGroup, ChunkSummary } from "./types.ts";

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
  uniqueEntries: number;
  logicalFiles: number;
}

export interface PackChunksOutput {
  index: PackIndex;
  chunks: PackedChunkData[];
  summaries: ChunkSummary[];
  dedupAliases: number;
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

  for (const group of ["media", "volatile"] as const) {
    const groupItems = sorted.filter((item) => item.chunkGroup === group);
    if (!groupItems.length) continue;

    // Deduplicate within each chunk group so volatile metadata never accidentally aliases media.
    const seenByKey = new Map<string, { chunkIdx: number; offset: number; length: number; mimeIdx: number }>();

    interface PendingChunk {
      parts: Uint8Array[];
      size: number;
      uniqueEntries: number;
      logicalFiles: number;
      entries: Array<{ relPath: string; dedupKey: string; offset: number; length: number; mimeIdx: number }>;
    }

    const pendingChunks: PendingChunk[] = [];
    let current: PendingChunk | null = null;

    const flushCurrent = () => {
      if (!current) return;
      pendingChunks.push(current);
      current = null;
    };

    for (const item of groupItems) {
      const mimeIdx = getMimeIdx(item.mime);
      const dedupLookup = options.dedupByHash ? `${item.dedupKey}|${mimeIdx}` : "";
      if (options.dedupByHash) {
        const existing = seenByKey.get(dedupLookup);
        if (existing) {
          files[item.relPath] = [existing.chunkIdx, existing.offset, existing.length, existing.mimeIdx];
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

      if (current && current.size > 0 && current.size + item.bytes.byteLength > options.chunkSizeBytes) {
        flushCurrent();
      }
      if (!current) {
        current = { parts: [], size: 0, uniqueEntries: 0, logicalFiles: 0, entries: [] };
      }

      const chunkIdx = chunks.length + pendingChunks.length;
      const offset = current.size;
      const length = item.bytes.byteLength;
      current.parts.push(item.bytes);
      current.size += length;
      current.uniqueEntries++;
      current.logicalFiles++;
      current.entries.push({ relPath: item.relPath, dedupKey: dedupLookup, offset, length, mimeIdx });

      files[item.relPath] = [chunkIdx, offset, length, mimeIdx];
      if (options.dedupByHash) {
        seenByKey.set(dedupLookup, { chunkIdx, offset, length, mimeIdx });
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
        uniqueEntries: pending.uniqueEntries,
        logicalFiles: pending.logicalFiles,
      });
    }
  }

  const index: PackIndex = {
    version: 1,
    profile: options.profile,
    chunks: chunks.map((c) => c.file),
    chunkSizes: chunks.map((c) => c.bytes.byteLength),
    mimes,
    files,
  };

  const summaries: ChunkSummary[] = chunks.map((c) => ({
    file: c.file,
    group: c.group,
    bytes: c.bytes.byteLength,
    uniqueEntries: c.uniqueEntries,
    logicalFiles: c.logicalFiles,
  }));

  return { index, chunks, summaries, dedupAliases };
}
