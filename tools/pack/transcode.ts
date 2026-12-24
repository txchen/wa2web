import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { EncodeSpec, PackProfile } from "./types.ts";

export function sha256Buffer(buf: Uint8Array): string {
  return createHash("sha256").update(buf).digest("hex");
}

export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`;
}

export function computeEncodeKey(sourceHash: string, spec: EncodeSpec): string {
  const paramHash = createHash("sha256").update(stableStringify(spec)).digest("hex").slice(0, 16);
  return `${sourceHash.slice(0, 32)}-${paramHash}`;
}

export function selectSeEncodeSpec(profile: PackProfile, durationSec: number | null): EncodeSpec {
  const { short, mid, long } = profile.audio.se;
  const tier =
    durationSec !== null && durationSec <= short.maxSec
      ? short
      : durationSec !== null && durationSec <= mid.maxSec
        ? mid
        : long;
  return {
    kind: "opus",
    bitrate: tier.bitrate,
    application: tier.application,
    channels: tier.channels,
    compressionLevel: tier.compressionLevel,
  };
}

export function ffmpegBin(): string {
  return process.env.FFMPEG || "ffmpeg";
}

function runFfmpeg(args: string[]): Promise<void> {
  const bin = ffmpegBin();
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, {
      stdio: ["ignore", "ignore", "pipe"],
      env: { ...process.env, SVT_LOG: "1" },
    });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on("error", reject);
    child.on("exit", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${bin} exited with code ${code}: ${stderr.trim().slice(-600)}`));
    });
  });
}

/** Fail-fast 1-frame decode check before running large transcode batches. */
export async function preflightDecodeMovie(sourcePath: string): Promise<void> {
  await runFfmpeg(["-v", "error", "-xerror", "-i", sourcePath, "-frames:v", "1", "-f", "null", "-"]);
}

export function cachePathForArtifact(cacheDir: string, encodeKey: string, ext: string): string {
  const shard = encodeKey.slice(0, 2);
  return join(cacheDir, shard, `${encodeKey}.${ext}`);
}

export function cacheDirForHls(cacheDir: string, encodeKey: string): string {
  const shard = encodeKey.slice(0, 2);
  return join(cacheDir, "hls", shard, encodeKey);
}

export function extForEncodeSpec(spec: EncodeSpec): string {
  switch (spec.kind) {
    case "opus":
      return "ogg";
    case "avif":
      return "avif";
    case "webp":
      return "webp";
    case "hls-av1":
      return "hls";
    case "passthrough":
      return "bin";
  }
}

export async function transcodeFileArtifact(
  sourcePath: string,
  spec: EncodeSpec,
  encodeKey: string,
  cacheDir: string,
): Promise<{ bytes: Uint8Array; cacheHit: boolean }> {
  if (spec.kind === "passthrough") {
    return { bytes: await readFile(sourcePath), cacheHit: true };
  }

  const ext = extForEncodeSpec(spec);
  const target = cachePathForArtifact(cacheDir, encodeKey, ext);
  if (existsSync(target)) {
    return { bytes: await readFile(target), cacheHit: true };
  }

  await mkdir(dirname(target), { recursive: true });
  const tmp = `${target}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;

  try {
    if (spec.kind === "opus") {
      const args = [
        "-y",
        "-v",
        "error",
        "-i",
        sourcePath,
        "-vn",
        "-c:a",
        "libopus",
        "-b:a",
        spec.bitrate,
        "-vbr",
        "on",
        "-application",
        spec.application,
        "-compression_level",
        String(spec.compressionLevel),
      ];
      if (spec.channels) args.push("-ac", String(spec.channels));
      args.push("-f", "ogg", tmp);
      await runFfmpeg(args);
    } else if (spec.kind === "avif") {
      await runFfmpeg([
        "-y",
        "-v",
        "error",
        "-i",
        sourcePath,
        "-c:v",
        "libsvtav1",
        "-crf",
        String(spec.crf),
        "-preset",
        String(spec.preset),
        "-svtav1-params",
        "avif=1",
        "-pix_fmt",
        "yuv420p",
        "-f",
        "avif",
        tmp,
      ]);
    } else if (spec.kind === "webp") {
      await runFfmpeg([
        "-y",
        "-v",
        "error",
        "-i",
        sourcePath,
        "-c:v",
        "libwebp",
        "-quality",
        String(spec.quality),
        "-compression_level",
        String(spec.effort),
        "-f",
        "webp",
        tmp,
      ]);
    } else {
      throw new Error(`Unsupported single-file spec: ${spec.kind}`);
    }

    await rename(tmp, target);
    return { bytes: await readFile(target), cacheHit: false };
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

export interface HlsTranscodeResult {
  cacheHit: boolean;
  totalBytes: number;
  segmentCount: number;
}

export async function transcodeMovieHls(
  sourcePath: string,
  spec: Extract<EncodeSpec, { kind: "hls-av1" }>,
  encodeKey: string,
  cacheDir: string,
  outMovieDir: string,
): Promise<HlsTranscodeResult> {
  const cachedDir = cacheDirForHls(cacheDir, encodeKey);
  const cachedDone = join(cachedDir, ".done");
  let cacheHit = existsSync(cachedDone) && existsSync(join(cachedDir, "index.m3u8"));

  if (!cacheHit) {
    const tmpDir = `${cachedDir}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
    await mkdir(tmpDir, { recursive: true });
    try {
      const args = [
        "-y",
        "-v",
        "error",
        "-i",
        sourcePath,
        "-c:v",
        "libsvtav1",
        "-crf",
        String(spec.crf),
        "-preset",
        String(spec.preset),
        "-pix_fmt",
        "yuv420p",
        "-force_key_frames",
        `expr:gte(t,n_forced*${spec.hlsTimeSec})`,
        "-c:a",
        spec.audioCodec,
        "-b:a",
        spec.audioBitrate,
        "-ac",
        "2",
        "-f",
        "hls",
        "-hls_segment_type",
        "fmp4",
        "-hls_flags",
        "independent_segments",
        "-hls_time",
        String(spec.hlsTimeSec),
        "-hls_playlist_type",
        "vod",
        "-hls_fmp4_init_filename",
        "init.mp4",
        "-hls_segment_filename",
        join(tmpDir, "seg_%03d.m4s"),
        join(tmpDir, "index.m3u8"),
      ];
      await runFfmpeg(args);
      await writeFile(join(tmpDir, ".done"), "ok\n");
      await rm(cachedDir, { recursive: true, force: true });
      await mkdir(dirname(cachedDir), { recursive: true });
      await rename(tmpDir, cachedDir);
    } catch (err) {
      await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
      throw err;
    }
  }

  await rm(outMovieDir, { recursive: true, force: true });
  await mkdir(outMovieDir, { recursive: true });

  const files = (await readdir(cachedDir)).filter((f) => f !== ".done").sort();
  let totalBytes = 0;
  let segmentCount = 0;
  for (const file of files) {
    const src = join(cachedDir, file);
    const dst = join(outMovieDir, file);
    await copyFile(src, dst);
    const st = await stat(dst);
    totalBytes += st.size;
    if (file.endsWith(".m4s")) segmentCount++;
  }

  return { cacheHit, totalBytes, segmentCount };
}

export async function runWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const limit = Math.max(1, Math.min(concurrency, items.length || 1));
  const results = Array.from<R>({ length: items.length });
  let next = 0;
  const runners = Array.from({ length: limit }, async () => {
    while (true) {
      const idx = next++;
      if (idx >= items.length) break;
      results[idx] = await worker(items[idx], idx);
    }
  });
  await Promise.all(runners);
  return results;
}
