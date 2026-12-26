export interface OpusEncodeConfig {
  bitrate: string;
  application: "audio" | "voip" | "lowdelay";
  channels?: number;
  compressionLevel: number;
}

export interface SeTierConfig extends OpusEncodeConfig {
  maxSec?: number;
}

export interface WebpEncodeConfig {
  format: "webp";
  quality: number;
  effort: number;
}

export interface BgImageConfig {
  format: "avif";
  crf: number;
  preset: number;
  alphaFallback: WebpEncodeConfig;
}

export interface MovieEncodeConfig {
  mode: "hls-lazy";
  drop480p: boolean;
  codec: "av1";
  crf: number;
  preset: number;
  audioCodec: "aac" | "libfdk_aac";
  audioBitrate: string;
  hlsTimeSec: number;
}

export interface PackProfile {
  name: string;
  chunkSizeMiB: number;
  pruneUnused: boolean;
  dedupByHash: boolean;
  audio: {
    format: "opus";
    voice: OpusEncodeConfig;
    bgm: OpusEncodeConfig;
    se: {
      short: SeTierConfig & { maxSec: number };
      mid: SeTierConfig & { maxSec: number };
      long: SeTierConfig;
    };
  };
  images: {
    bgs: BgImageConfig;
    sprites: WebpEncodeConfig;
  };
  movies: MovieEncodeConfig;
}

export type AssetCategory =
  | "voice"
  | "bgm"
  | "se"
  | "bgs"
  | "sprites"
  | "fonts"
  | "movies"
  | "data"
  | "manual"
  | "shell";

export type ChunkGroup = "boot" | "media" | "volatile";

export type EncodeSpec =
  | { kind: "passthrough" }
  | { kind: "opus"; bitrate: string; application: string; channels?: number; compressionLevel: number }
  | { kind: "avif"; crf: number; preset: number }
  | { kind: "webp"; quality: number; effort: number }
  | {
      kind: "hls-av1";
      crf: number;
      preset: number;
      audioCodec: string;
      audioBitrate: string;
      hlsTimeSec: number;
    };

export interface CategorySummary {
  totalInPublic: number;
  referenced: number;
  pruned: number;
  uniqueEncoded: number;
  dedupAliases: number;
  rawBytes: number;
  packedBytes: number;
  gzipEntries: number;
  gzipRawBytes: number;
  gzipPackedBytes: number;
  cacheHits: number;
  cacheMisses: number;
}

export interface ChunkSummary {
  file: string;
  group: ChunkGroup;
  bytes: number;
  rawBytes: number;
  uniqueEntries: number;
  logicalFiles: number;
  gzipEntries: number;
}

export interface BuildReport {
  profile: string;
  sample: boolean;
  dryRun: boolean;
  externalSw: boolean;
  generatedAt: string;
  chunkSizeMiB: number;
  totals: {
    publicFiles: number;
    keptFiles: number;
    prunedFiles: number;
    dedupAliases: number;
    rawBytes: number;
    packedChunkBytes: number;
    volatileRawBytes: number;
    volatilePackedBytes: number;
    gzipEntries: number;
    gzipRawBytes: number;
    gzipPackedBytes: number;
    gzipSavedBytes: number;
    hlsMovieBytes: number;
    chunksCount: number;
    bootChunksCount: number;
    mediaChunksCount: number;
    volatileChunksCount: number;
    cacheHits: number;
    cacheMisses: number;
  };
  categories: Record<AssetCategory, CategorySummary>;
  chunks: ChunkSummary[];
  movies: Array<{
    stem: string;
    sourcePath: string;
    playlistPath: string;
    rawBytes: number;
    hlsBytes: number;
    segmentCount: number;
    cacheHit: boolean;
  }>;
}
