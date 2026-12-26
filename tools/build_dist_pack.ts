import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { basename, dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Manifest } from "../src/core/media.ts";
import { packIntoChunks, type PackInputItem } from "./pack/chunker.ts";
import { canEncodeAvifSafely, inspectPng, probeAudioDuration } from "./pack/mediaProbe.ts";
import { collectReachableAssets } from "./pack/reachability.ts";
import {
  cacheDirForHls,
  cachePathForArtifact,
  computeEncodeKey,
  extForEncodeSpec,
  ffmpegBin,
  preflightDecodeMovie,
  runWithConcurrency,
  selectSeEncodeSpec,
  sha256Buffer,
  transcodeFileArtifact,
  transcodeMovieHls,
} from "./pack/transcode.ts";
import type {
  AssetCategory,
  BuildReport,
  CategorySummary,
  ChunkGroup,
  EncodeSpec,
  PackProfile,
} from "./pack/types.ts";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PUBLIC_DIR = join(REPO_ROOT, "public");
const DEFAULT_PROFILE = join(REPO_ROOT, "tools/pack-profiles/gameroom-default.json");
const DEFAULT_CACHE = join(REPO_ROOT, ".work/transcode-cache");
const SW_PACK_SRC = join(REPO_ROOT, "tools/pack/sw-pack.js");

const ALL_CATEGORIES: readonly AssetCategory[] = [
  "voice",
  "bgm",
  "se",
  "bgs",
  "sprites",
  "fonts",
  "movies",
  "data",
  "manual",
  "shell",
];

interface CliOptions {
  profilePath: string;
  outDir?: string;
  cacheDir: string;
  jobs: number;
  dryRun: boolean;
  sample: boolean;
  skipAppBuild: boolean;
  externalSw: boolean;
}

function parseArgs(argv: string[]): CliOptions {
  let profilePath = DEFAULT_PROFILE;
  let outDir: string | undefined;
  let cacheDir = DEFAULT_CACHE;
  let jobs = Math.max(1, availableParallelism() - 1);
  let dryRun = false;
  let sample = false;
  let skipAppBuild = false;
  let externalSw = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--profile") profilePath = resolve(argv[++i]);
    else if (arg.startsWith("--profile=")) profilePath = resolve(arg.slice("--profile=".length));
    else if (arg === "--out") outDir = resolve(argv[++i]);
    else if (arg.startsWith("--out=")) outDir = resolve(arg.slice("--out=".length));
    else if (arg === "--cache") cacheDir = resolve(argv[++i]);
    else if (arg.startsWith("--cache=")) cacheDir = resolve(arg.slice("--cache=".length));
    else if (arg === "--jobs") jobs = Math.max(1, Number(argv[++i]));
    else if (arg.startsWith("--jobs=")) jobs = Math.max(1, Number(arg.slice("--jobs=".length)));
    else if (arg === "--dry-run") dryRun = true;
    else if (arg === "--sample") sample = true;
    else if (arg === "--skip-app-build") skipAppBuild = true;
    else if (arg === "--external-sw") externalSw = true;
    else if (arg === "--help" || arg === "-h") {
      console.log(`Usage: node tools/build_dist_pack.ts [options]
  --profile <path>   Profile JSON (default: tools/pack-profiles/gameroom-default.json)
  --out <dir>        Output directory (default: dist-pack/<profile>[-sample])
  --cache <dir>      Transcode cache directory (default: .work/transcode-cache)
  --jobs <N>         Parallel worker count (default: cpus - 1)
  --dry-run          Plan inventory, pruning, dedup and cache hits without encoding
  --sample           Build a small representative sample bundle for E2E verification
  --skip-app-build   Skip Vite app build step
  --external-sw      Build with WA2_EXTERNAL_SW=1 and omit pack-sw.js for host SW integration`);
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return { profilePath, outDir, cacheDir, jobs, dryRun, sample, skipAppBuild, externalSw };
}

// Title atlases, window plates and the opening cues of IC 1001/1002.
function isBootAsset(path: string): boolean {
  return /^assets\/(?:sys|title|fonts)\//.test(path) ||
    /^assets\/bgs\/[^/]+\/(?:T\d{4}|sys_\d+|calender_\d+|weather|f0000|f0070|b106010|b102210|b990000|b100101|b100401)\.png$/i.test(path) ||
    path === "assets/sprites/ic/tak001111.png" ||
    /^assets\/audio\/(?:bgm\/ic\/bgm000(?:04|05|12|13)|se\/ic\/se00(?:568|569|749)|voice\/ic\/v0000\d)\.ogg$/.test(path);
}

export function categorizeAsset(relPath: string): { category: AssetCategory; chunkGroup: ChunkGroup } {
  const chunkGroup = isBootAsset(relPath) ? "boot" : "media";
  if (relPath.startsWith("assets/audio/voice/")) return { category: "voice", chunkGroup };
  if (relPath.startsWith("assets/audio/bgm/")) return { category: "bgm", chunkGroup };
  if (relPath.startsWith("assets/audio/se/")) return { category: "se", chunkGroup };
  if (relPath.startsWith("assets/bgs/")) return { category: "bgs", chunkGroup };
  if (relPath.startsWith("assets/sprites/")) return { category: "sprites", chunkGroup };
  if (relPath.startsWith("assets/fonts/")) return { category: "fonts", chunkGroup };
  if (relPath.startsWith("assets/movies/")) return { category: "movies", chunkGroup };
  if (relPath.startsWith("data/")) return { category: "data", chunkGroup: "volatile" };
  if (relPath.startsWith("manual/")) return { category: "manual", chunkGroup: "volatile" };
  return { category: "shell", chunkGroup: chunkGroup === "boot" ? "boot" : "volatile" };
}

function mimeForPassthrough(relPath: string): string {
  switch (extname(relPath).toLowerCase()) {
    case ".json":
      return "application/json; charset=utf-8";
    case ".txt":
      return "text/plain; charset=utf-8";
    case ".htm":
    case ".html":
      return "text/html; charset=utf-8";
    case ".png":
      return "image/png";
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".gif":
      return "image/gif";
    case ".webp":
      return "image/webp";
    case ".avif":
      return "image/avif";
    case ".css":
      return "text/css; charset=utf-8";
    case ".webmanifest":
      return "application/manifest+json; charset=utf-8";
    case ".zip":
      return "application/zip";
    default:
      return "application/octet-stream";
  }
}

export function rewriteManifestMovies(manifest: Manifest, profile: PackProfile): Manifest {
  const rewrittenMovies: Record<string, string | null> = {};
  const hdStems = new Map<string, string>();

  for (const [key, rel] of Object.entries(manifest.movies)) {
    if (!rel) continue;
    if (profile.movies.drop480p && key.endsWith("1")) continue;
    const stem = basename(rel, extname(rel));
    const hlsPath = `assets/movies/${stem}/index.m3u8`;
    rewrittenMovies[key] = hlsPath;
    hdStems.set(key, hlsPath);
  }

  if (profile.movies.drop480p) {
    for (const [key, rel] of Object.entries(manifest.movies)) {
      if (!rel || !key.endsWith("1")) continue;
      const hdKey = `${key.slice(0, -1)}0`;
      const hdPath = hdStems.get(hdKey);
      if (hdPath) rewrittenMovies[key] = hdPath;
    }
  }

  return {
    ...manifest,
    movies: rewrittenMovies,
  };
}

function selectSampleSubset(
  keptFiles: readonly string[],
  publicDir: string,
  manifest: Manifest,
): Set<string> {
  const kept = new Set(keptFiles);
  const picked = new Set<string>();
  const pick = (rel: string) => {
    if (kept.has(rel)) picked.add(rel);
  };

  // Core manifest, title UI, calendar, and shell files.
  for (const rel of [
    "data/manifest.json",
    "data/scenario/1001.json",
    "data/scripts/root/1001.txt",
    "data/scenario/5000.json",
    "data/scripts/root/5000.txt",
    "manual/index.htm",
    "manual/thanks.htm",
    "favicon.png",
    "app.webmanifest",
    "assets/bgs/ic/T0000.png",
    "assets/bgs/root/T0000.png",
    "assets/bgs/root/T0010.png",
    "assets/bgs/root/T0020.png",
    "assets/bgs/root/T0101.png",
    "assets/bgs/root/T0201.png",
    "assets/bgs/root/weather.png",
    "assets/bgs/root/sys_00000.png",
    "assets/bgs/root/sys_00001.png",
    "assets/bgs/root/sys_00010.png",
    "assets/bgs/root/sys_00011.png",
    "assets/bgs/root/sys_00200.png",
    "assets/bgs/root/sys_03000.png",
    "assets/bgs/root/sys_04010.png",
    "assets/bgs/patch/sys_01010.png",
    "assets/bgs/root/calender_00.png",
    "assets/bgs/root/calender_10.png",
    "assets/bgs/root/calender_11.png",
  ]) {
    pick(rel);
  }

  // 10 representative voices (including sound.sample).
  if (manifest.sound.sample) pick(`assets/audio/voice/${manifest.sound.sample}.ogg`);
  const voices = keptFiles.filter((f) => f.startsWith("assets/audio/voice/"));
  for (const v of voices) {
    if ([...picked].filter((p) => p.startsWith("assets/audio/voice/")).length >= 10) break;
    pick(v);
  }

  // 2 BGMs.
  const bgms = keptFiles.filter((f) => f.startsWith("assets/audio/bgm/"));
  for (const b of bgms.slice(0, 2)) pick(b);

  // 4 opaque BGs (from bak/ic_bak).
  const opaqueBgs = keptFiles.filter(
    (f) => f.startsWith("assets/bgs/bak/") || f.startsWith("assets/bgs/ic_bak/"),
  );
  for (const bg of opaqueBgs.slice(0, 4)) pick(bg);

  // 3 alpha sprites.
  const sprites = keptFiles.filter((f) => f.startsWith("assets/sprites/"));
  for (const sp of sprites.slice(0, 3)) pick(sp);

  // 1 movie: startup movie mv000.mp4 (short 15s HD clip).
  pick("assets/movies/mv000.mp4");

  return picked;
}

async function pickSampleSeTiers(
  keptFiles: readonly string[],
  publicDir: string,
  profile: PackProfile,
): Promise<string[]> {
  const ses = keptFiles.filter((f) => f.startsWith("assets/audio/se/"));
  const chosen: string[] = [];
  let shortCount = 0;
  let midCount = 0;
  let longCount = 0;
  for (const se of ses) {
    if (shortCount >= 2 && midCount >= 1 && longCount >= 1) break;
    const buf = await readFile(join(publicDir, se));
    const dur = probeAudioDuration(buf);
    if (dur === null) continue;
    if (dur <= profile.audio.se.short.maxSec && shortCount < 2) {
      chosen.push(se);
      shortCount++;
    } else if (
      dur > profile.audio.se.short.maxSec &&
      dur <= profile.audio.se.mid.maxSec &&
      midCount < 1
    ) {
      chosen.push(se);
      midCount++;
    } else if (dur > profile.audio.se.mid.maxSec && longCount < 1) {
      chosen.push(se);
      longCount++;
    }
  }
  return chosen;
}

function emptyCategorySummary(): CategorySummary {
  return {
    totalInPublic: 0,
    referenced: 0,
    pruned: 0,
    uniqueEncoded: 0,
    dedupAliases: 0,
    rawBytes: 0,
    packedBytes: 0,
    gzipEntries: 0,
    gzipRawBytes: 0,
    gzipPackedBytes: 0,
    cacheHits: 0,
    cacheMisses: 0,
  };
}

function runVitePackBuild(outDir: string, externalSw: boolean): Promise<void> {
  return new Promise((resolveRun, rejectRun) => {
    const vpBin = join(REPO_ROOT, "node_modules/.bin/vp");
    const env: NodeJS.ProcessEnv = { ...process.env, WA2_PACK_BUILD: "1" };
    if (externalSw) env.WA2_EXTERNAL_SW = "1";
    else delete env.WA2_EXTERNAL_SW;
    const child = spawn(vpBin, ["build", "--outDir", outDir], {
      cwd: REPO_ROOT,
      stdio: "inherit",
      env,
    });
    child.on("error", rejectRun);
    child.on("exit", (code) => {
      if (code === 0) resolveRun();
      else rejectRun(new Error(`vp build exited with code ${code}`));
    });
  });
}

function formatMiB(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

async function main() {
  const started = Date.now();
  const opts = parseArgs(process.argv.slice(2));
  const profile = JSON.parse(await readFile(opts.profilePath, "utf8")) as PackProfile;
  const manifest = JSON.parse(await readFile(join(PUBLIC_DIR, "data/manifest.json"), "utf8")) as Manifest;

  const outDir =
    opts.outDir ?? join(REPO_ROOT, "dist-pack", opts.sample ? `${profile.name}-sample` : profile.name);

  const reach = collectReachableAssets(REPO_ROOT, PUBLIC_DIR, manifest, {
    drop480p: profile.movies.drop480p,
  });

  const categories = Object.fromEntries(
    ALL_CATEGORIES.map((c) => [c, emptyCategorySummary()]),
  ) as Record<AssetCategory, CategorySummary>;

  for (const rel of reach.allPublicFiles) {
    const { category } = categorizeAsset(rel);
    categories[category].totalInPublic++;
  }

  let keptList = profile.pruneUnused
    ? reach.allPublicFiles.filter((rel) => reach.reachable.has(rel))
    : [...reach.allPublicFiles];

  for (const rel of reach.allPublicFiles) {
    const { category } = categorizeAsset(rel);
    if (profile.pruneUnused && !reach.reachable.has(rel)) categories[category].pruned++;
    else categories[category].referenced++;
  }

  if (opts.sample) {
    const sampleSet = selectSampleSubset(keptList, PUBLIC_DIR, manifest);
    for (const se of await pickSampleSeTiers(keptList, PUBLIC_DIR, profile)) sampleSet.add(se);
    keptList = keptList.filter((rel) => sampleSet.has(rel));
  }

  const chunkFiles = keptList.filter((rel) => !rel.startsWith("assets/movies/"));
  const movieFiles = keptList.filter((rel) => rel.startsWith("assets/movies/"));

  const rewrittenManifestBytes = Buffer.from(
    JSON.stringify(rewriteManifestMovies(manifest, profile)),
    "utf8",
  );

  // Plan every non-movie asset: source hash, encode spec, cache status, dedup tracking.
  interface PlannedFileJob {
    relPath: string;
    category: AssetCategory;
    chunkGroup: ChunkGroup;
    rawBytes: number;
    sourceHash: string;
    encodeKey: string;
    encodeSpec: EncodeSpec;
    outputMime: string;
    inlineBytes?: Uint8Array;
  }

  const plannedJobs = await runWithConcurrency(chunkFiles, Math.min(32, opts.jobs * 4), async (relPath) => {
    const { category, chunkGroup } = categorizeAsset(relPath);
    const fullPath = join(PUBLIC_DIR, relPath);
    const isManifest = relPath === "data/manifest.json";
    const srcBuf = isManifest ? rewrittenManifestBytes : await readFile(fullPath);
    const rawBytes = srcBuf.byteLength;
    const sourceHash = sha256Buffer(srcBuf);

    let encodeSpec: EncodeSpec = { kind: "passthrough" };
    let outputMime = mimeForPassthrough(relPath);

    if (category === "voice") {
      encodeSpec = {
        kind: "opus",
        bitrate: profile.audio.voice.bitrate,
        application: profile.audio.voice.application,
        channels: profile.audio.voice.channels,
        compressionLevel: profile.audio.voice.compressionLevel,
      };
      outputMime = "audio/ogg";
    } else if (category === "bgm") {
      encodeSpec = {
        kind: "opus",
        bitrate: profile.audio.bgm.bitrate,
        application: profile.audio.bgm.application,
        channels: profile.audio.bgm.channels,
        compressionLevel: profile.audio.bgm.compressionLevel,
      };
      outputMime = "audio/ogg";
    } else if (category === "se") {
      const duration = probeAudioDuration(srcBuf);
      encodeSpec = selectSeEncodeSpec(profile, duration);
      outputMime = "audio/ogg";
    } else if (category === "bgs") {
      const pngInfo = inspectPng(srcBuf);
      if (canEncodeAvifSafely(pngInfo)) {
        encodeSpec = {
          kind: "avif",
          crf: profile.images.bgs.crf,
          preset: profile.images.bgs.preset,
        };
        outputMime = "image/avif";
      } else {
        encodeSpec = {
          kind: "webp",
          quality: profile.images.bgs.alphaFallback.quality,
          effort: profile.images.bgs.alphaFallback.effort,
        };
        outputMime = "image/webp";
      }
    } else if (category === "sprites") {
      encodeSpec = {
        kind: "webp",
        quality: profile.images.sprites.quality,
        effort: profile.images.sprites.effort,
      };
      outputMime = "image/webp";
    }

    const encodeKey = computeEncodeKey(sourceHash, encodeSpec);
    return {
      relPath,
      category,
      chunkGroup,
      rawBytes,
      sourceHash,
      encodeKey,
      encodeSpec,
      outputMime,
      inlineBytes: isManifest ? rewrittenManifestBytes : undefined,
    } satisfies PlannedFileJob;
  });

  // Deduplicate transcode work by (encodeKey, outputMime) when dedupByHash is enabled.
  const uniqueEncodeJobs = new Map<string, PlannedFileJob>();
  let totalRawBytes = 0;
  let totalDedupAliases = 0;
  let totalCacheHits = 0;
  let totalCacheMisses = 0;

  for (const job of plannedJobs) {
    totalRawBytes += job.rawBytes;
    categories[job.category].rawBytes += job.rawBytes;
    const dedupId = profile.dedupByHash ? `${job.encodeKey}|${job.outputMime}` : job.relPath;
    if (uniqueEncodeJobs.has(dedupId)) {
      categories[job.category].dedupAliases++;
      totalDedupAliases++;
    } else {
      uniqueEncodeJobs.set(dedupId, job);
      categories[job.category].uniqueEncoded++;
      if (job.encodeSpec.kind === "passthrough") {
        categories[job.category].cacheHits++;
        totalCacheHits++;
      } else {
        const cached = cachePathForArtifact(opts.cacheDir, job.encodeKey, extForEncodeSpec(job.encodeSpec));
        if (existsSync(cached)) {
          categories[job.category].cacheHits++;
          totalCacheHits++;
        } else {
          categories[job.category].cacheMisses++;
          totalCacheMisses++;
        }
      }
    }
  }

  // Plan movies (lazy HLS, never chunk-packed).
  const moviePlans = await runWithConcurrency(movieFiles, Math.min(8, opts.jobs), async (relPath) => {
    const fullPath = join(PUBLIC_DIR, relPath);
    const st = await stat(fullPath);
    const buf = await readFile(fullPath);
    const sourceHash = sha256Buffer(buf);
    const stem = basename(relPath, extname(relPath));
    const spec: Extract<EncodeSpec, { kind: "hls-av1" }> = {
      kind: "hls-av1",
      crf: profile.movies.crf,
      preset: profile.movies.preset,
      audioCodec: profile.movies.audioCodec,
      audioBitrate: profile.movies.audioBitrate,
      hlsTimeSec: profile.movies.hlsTimeSec,
    };
    const encodeKey = computeEncodeKey(sourceHash, spec);
    const cachedDir = cacheDirForHls(opts.cacheDir, encodeKey);
    const cacheHit = existsSync(join(cachedDir, ".done")) && existsSync(join(cachedDir, "index.m3u8"));
    return {
      relPath,
      stem,
      playlistPath: `assets/movies/${stem}/index.m3u8`,
      rawBytes: st.size,
      spec,
      encodeKey,
      cacheHit,
    };
  });

  for (const m of moviePlans) {
    totalRawBytes += m.rawBytes;
    categories.movies.rawBytes += m.rawBytes;
    categories.movies.uniqueEncoded++;
    if (m.cacheHit) {
      categories.movies.cacheHits++;
      totalCacheHits++;
    } else {
      categories.movies.cacheMisses++;
      totalCacheMisses++;
    }
  }

  if (opts.dryRun) {
    const report: BuildReport = {
      profile: profile.name,
      sample: opts.sample,
      dryRun: true,
      externalSw: opts.externalSw,
      generatedAt: new Date().toISOString(),
      chunkSizeMiB: profile.chunkSizeMiB,
      totals: {
        publicFiles: reach.allPublicFiles.length,
        keptFiles: keptList.length,
        prunedFiles: reach.allPublicFiles.length - keptList.length,
        dedupAliases: totalDedupAliases,
        rawBytes: totalRawBytes,
        packedChunkBytes: 0,
        volatileRawBytes: 0,
        volatilePackedBytes: 0,
        gzipEntries: 0,
        gzipRawBytes: 0,
        gzipPackedBytes: 0,
        gzipSavedBytes: 0,
        hlsMovieBytes: 0,
        chunksCount: 0,
        bootChunksCount: 0,
        mediaChunksCount: 0,
        volatileChunksCount: 0,
        cacheHits: totalCacheHits,
        cacheMisses: totalCacheMisses,
      },
      categories,
      chunks: [],
      movies: moviePlans.map((m) => ({
        stem: m.stem,
        sourcePath: m.relPath,
        playlistPath: m.playlistPath,
        rawBytes: m.rawBytes,
        hlsBytes: 0,
        segmentCount: 0,
        cacheHit: m.cacheHit,
      })),
    };

    console.log(`\n=== WA2 Dist Pack Dry-Run (${profile.name}${opts.sample ? " [SAMPLE]" : ""}) ===`);
    console.log(
      `Public files: ${report.totals.publicFiles} | Kept: ${report.totals.keptFiles} | Pruned: ${report.totals.prunedFiles} | Dedup aliases: ${report.totals.dedupAliases}`,
    );
    console.log(
      `Raw kept size: ${formatMiB(report.totals.rawBytes)} | Cache hits: ${report.totals.cacheHits} | Cache misses: ${report.totals.cacheMisses}`,
    );
    console.log("\nCategory breakdown:");
    for (const cat of ALL_CATEGORIES) {
      const c = categories[cat];
      if (!c.totalInPublic) continue;
      console.log(
        `  ${cat.padEnd(8)} total=${String(c.totalInPublic).padStart(5)} ref=${String(c.referenced).padStart(5)} pruned=${String(c.pruned).padStart(5)} unique=${String(c.uniqueEncoded).padStart(5)} dedup=${String(c.dedupAliases).padStart(4)} raw=${formatMiB(c.rawBytes).padStart(11)} cache=${c.cacheHits}/${c.cacheHits + c.cacheMisses}`,
      );
    }
    console.log(`\nDry-run finished in ${((Date.now() - started) / 1000).toFixed(2)}s`);
    return;
  }

  // Fail-fast 1-frame decode preflight on uncached movies before spending time on the main batch.
  const uncachedMovies = moviePlans.filter((m) => !m.cacheHit);
  if (uncachedMovies.length) {
    const failedMovies: Array<{ path: string; reason: string }> = [];
    for (const m of uncachedMovies) {
      try {
        await preflightDecodeMovie(join(PUBLIC_DIR, m.relPath));
      } catch (err) {
        failedMovies.push({
          path: m.relPath,
          reason: err instanceof Error ? err.message : String(err),
        });
      }
    }
    if (failedMovies.length) {
      const details = failedMovies.map((f) => `  - ${f.path}: ${f.reason.split("\n").pop()}`).join("\n");
      throw new Error(
        `Movie decode preflight failed with ${ffmpegBin()} for ${failedMovies.length} movie(s):\n${details}\n` +
          `Hint: Set FFMPEG=/path/to/ffmpeg using a build with native H.264 decoding (not ffmpeg-free/libopenh264).`,
      );
    }
  }

  // Real build: first build Vite app (if not skipped), then transcode & pack!
  if (!opts.skipAppBuild) {
    await runVitePackBuild(outDir, opts.externalSw);
  } else {
    await mkdir(outDir, { recursive: true });
  }

  await mkdir(opts.cacheDir, { recursive: true });

  // Transcode unique non-movie artifacts in parallel.
  const uniqueList = [...uniqueEncodeJobs.entries()];
  const encodedByKey = new Map<string, Uint8Array>();

  await runWithConcurrency(uniqueList, opts.jobs, async ([dedupId, job]) => {
    if (job.inlineBytes) {
      encodedByKey.set(dedupId, job.inlineBytes);
      return;
    }
    const res = await transcodeFileArtifact(
      join(PUBLIC_DIR, job.relPath),
      job.encodeSpec,
      job.encodeKey,
      opts.cacheDir,
    );
    encodedByKey.set(dedupId, res.bytes);
  });

  // Assemble pack inputs for deterministic chunk packing.
  const packInputs: PackInputItem[] = [];
  for (const job of plannedJobs) {
    const dedupId = profile.dedupByHash ? `${job.encodeKey}|${job.outputMime}` : job.relPath;
    const bytes = encodedByKey.get(dedupId);
    if (!bytes) throw new Error(`Missing encoded bytes for ${job.relPath}`);
    packInputs.push({
      relPath: job.relPath,
      category: job.category,
      chunkGroup: job.chunkGroup,
      dedupKey: job.encodeKey,
      mime: job.outputMime,
      bytes,
    });
  }

  const packed = packIntoChunks(packInputs, {
    profile: profile.name,
    chunkSizeBytes: Math.round(profile.chunkSizeMiB * 1024 * 1024),
    dedupByHash: profile.dedupByHash,
  });

  for (const [cat, stats] of Object.entries(packed.categoryStats)) {
    const summary = categories[cat as AssetCategory];
    if (!summary) continue;
    summary.packedBytes = stats.packedBytes;
    summary.gzipEntries = stats.gzipEntries;
    summary.gzipRawBytes = stats.gzipRawBytes;
    summary.gzipPackedBytes = stats.gzipPackedBytes;
  }

  const chunksDir = join(outDir, "chunks");
  await rm(chunksDir, { recursive: true, force: true });
  await mkdir(chunksDir, { recursive: true });

  for (const chunk of packed.chunks) {
    await writeFile(join(outDir, chunk.file), chunk.bytes);
  }

  const indexJson = JSON.stringify(packed.index);
  const indexHash = sha256Buffer(Buffer.from(indexJson, "utf8")).slice(0, 16);
  await writeFile(join(outDir, "pack-index.json"), indexJson);
  if (opts.externalSw) {
    await rm(join(outDir, "pack-sw.js"), { force: true });
  } else {
    const swSource = await readFile(SW_PACK_SRC, "utf8");
    await writeFile(join(outDir, "pack-sw.js"), `// pack-index: ${indexHash}\nself.PACK_INDEX_REVISION = "${indexHash}";\n${swSource}`);
  }

  // Emit small root web shell files alongside index.html so browser icon/manifest work before SW claim.
  for (const loose of ["favicon.png", "app.webmanifest"]) {
    const src = join(PUBLIC_DIR, loose);
    if (existsSync(src)) await copyFile(src, join(outDir, loose));
  }

  // Transcode lazy HLS movies.
  let hlsMovieBytes = 0;
  const movieReports: BuildReport["movies"] = [];
  for (const m of moviePlans) {
    const outMovieDir = join(outDir, "assets/movies", m.stem);
    const res = await transcodeMovieHls(
      join(PUBLIC_DIR, m.relPath),
      m.spec,
      m.encodeKey,
      opts.cacheDir,
      outMovieDir,
    );
    hlsMovieBytes += res.totalBytes;
    categories.movies.packedBytes += res.totalBytes;
    movieReports.push({
      stem: m.stem,
      sourcePath: m.relPath,
      playlistPath: m.playlistPath,
      rawBytes: m.rawBytes,
      hlsBytes: res.totalBytes,
      segmentCount: res.segmentCount,
      cacheHit: res.cacheHit,
    });
  }

  const packedChunkBytes = packed.chunks.reduce((sum, c) => sum + c.bytes.byteLength, 0);
  const volatileChunks = packed.chunks.filter((c) => c.group === "volatile");
  const volatileRawBytes = volatileChunks.reduce((sum, c) => sum + c.rawBytes, 0);
  const volatilePackedBytes = volatileChunks.reduce((sum, c) => sum + c.bytes.byteLength, 0);
  const report: BuildReport = {
    profile: profile.name,
    sample: opts.sample,
    dryRun: false,
    externalSw: opts.externalSw,
    generatedAt: new Date().toISOString(),
    chunkSizeMiB: profile.chunkSizeMiB,
    totals: {
      publicFiles: reach.allPublicFiles.length,
      keptFiles: keptList.length,
      prunedFiles: reach.allPublicFiles.length - keptList.length,
      dedupAliases: packed.dedupAliases,
      rawBytes: totalRawBytes,
      packedChunkBytes,
      volatileRawBytes,
      volatilePackedBytes,
      gzipEntries: packed.gzip.entries,
      gzipRawBytes: packed.gzip.rawBytes,
      gzipPackedBytes: packed.gzip.packedBytes,
      gzipSavedBytes: packed.gzip.savedBytes,
      hlsMovieBytes,
      chunksCount: packed.chunks.length,
      bootChunksCount: packed.chunks.filter((c) => c.group === "boot").length,
      mediaChunksCount: packed.chunks.filter((c) => c.group === "media").length,
      volatileChunksCount: volatileChunks.length,
      cacheHits: totalCacheHits,
      cacheMisses: totalCacheMisses,
    },
    categories,
    chunks: packed.summaries,
    movies: movieReports,
  };

  await writeFile(join(outDir, "build-report.json"), JSON.stringify(report, null, 2));

  const gzipPct =
    packed.gzip.rawBytes > 0 ? ((packed.gzip.savedBytes / packed.gzip.rawBytes) * 100).toFixed(1) : "0.0";
  console.log(`\n=== WA2 Dist Pack Built (${profile.name}${opts.sample ? " [SAMPLE]" : ""}) ===`);
  console.log(`Output: ${outDir}`);
  console.log(
    `Files packed: ${Object.keys(packed.index.files).length} (${packed.dedupAliases} dedup aliases) -> ${packed.chunks.length} chunk(s) (${formatMiB(packedChunkBytes)})`,
  );
  console.log(
    `Volatile chunks: ${formatMiB(volatileRawBytes)} raw -> ${formatMiB(volatilePackedBytes)} packed | Gzip: ${packed.gzip.entries} entries, saved ${formatMiB(packed.gzip.savedBytes)} (${gzipPct}%)`,
  );
  console.log(
    `Movies (lazy HLS): ${movieReports.length} (${formatMiB(hlsMovieBytes)}) | Cache hits: ${totalCacheHits}/${totalCacheHits + totalCacheMisses}`,
  );
  console.log(`Done in ${((Date.now() - started) / 1000).toFixed(2)}s`);
}

if (resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
