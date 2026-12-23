/** Download live Pages assets and losslessly reconstruct the public/ source tree. */
import { removeLegacyScripts, trimSceneManifest } from "./scene_manifest.mjs";
import { createHash } from "node:crypto";
import { copyFile, link, mkdir, readFile, readdir, rename, stat, unlink, writeFile } from "node:fs/promises";
import { dirname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";
import { encodePcmEffect } from "./pcm_effects.mjs";

const DEFAULT_BASE = "https://white-album-2-web.pages.dev/";
const DEFAULT_CONCURRENCY = 16;
const MAX_RETRIES = 5;
const SECTION_SIZE = 256;

const MANUAL_PAGES = [
  "index", "menu",
  "first", "spec", "setup", "game",
  "scenario1", "scenario2", "scenario3", "scenario4",
  "scenario5", "scenario6", "scenario7", "scenario8",
  "thanks",
];

const CF_ANALYTICS_RE = /<!--\s*Cloudflare Pages Analytics\s*-->[\s\S]*?<!--\s*Cloudflare Pages Analytics\s*-->/gi;

const BUILD_ONLY_MANIFEST_KEYS = new Set([
  "build",
  "entryPlates",
  "losslessPlates",
  "skyPatch",
  "voicePacks",
  "audioAliases",
  "pcmEffects",
  "pcmStreams",
  "musicBytes",
  "musicStarts",
  "titleAssets",
  "savePreviews",
  "entryPreviews",
  "mediaIndexes",
  "scriptRevisions",
]);

const SKIP_MEDIA_SECTIONS = new Set(["save-previews", "entry-previews"]);

const sha256 = (buf, encoding) => createHash("sha256").update(buf).digest(encoding);
const pad5 = n => String(n).padStart(5, "0");
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function decodeRelPath(urlKey) {
  const parts = urlKey.split("/").map(seg => decodeURIComponent(seg));
  if (parts.some(seg => !seg || seg === "." || seg === ".." || seg.includes("\\"))) {
    throw new Error("Unsafe relative path: " + urlKey);
  }
  return parts.join("/");
}

function isSpaFallback(buf) {
  const head = buf.subarray(0, 512).toString("utf8").trimStart().toLowerCase();
  return head.startsWith("<!doctype html") && head.includes("wa2-build");
}

async function writeAtomic(filePath, data) {
  await mkdir(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.part`;
  await writeFile(tmp, data);
  await rename(tmp, filePath);
}

async function readIfExists(filePath) {
  try {
    return await readFile(filePath);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

async function fetchBuffer(url, { timeoutMs = 30000, expectedSha256Base64, expectedSha256Hex, allowMissing = false } = {}) {
  let lastError;
  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    try {
      const res = await fetch(url, {
        cache: "no-cache",
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.status === 404 && allowMissing) return null;
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
      const buf = Buffer.from(await res.arrayBuffer());
      if (isSpaFallback(buf)) {
        if (allowMissing) return null;
        throw new Error(`SPA index.html fallback returned for ${url}`);
      }
      if (expectedSha256Base64 && sha256(buf, "base64") !== expectedSha256Base64) {
        throw new Error(`SHA-256 mismatch for ${url}`);
      }
      if (expectedSha256Hex && sha256(buf, "hex") !== expectedSha256Hex) {
        throw new Error(`SHA-256 hex mismatch for ${url}`);
      }
      return buf;
    } catch (error) {
      lastError = error;
      if (attempt < MAX_RETRIES) {
        const delay = 500 * (2 ** (attempt - 1)) + Math.floor(Math.random() * 250);
        await sleep(delay);
      }
    }
  }
  throw lastError;
}

async function runPool(items, concurrency, task) {
  let cursor = 0;
  const errors = [];
  async function worker() {
    while (cursor < items.length) {
      const i = cursor++;
      try {
        await task(items[i], i);
      } catch (error) {
        errors.push({ item: items[i], error });
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, Math.max(1, items.length)) }, worker));
  if (errors.length) {
    const sample = errors.slice(0, 5).map(e => e.error?.message || String(e.error)).join("\n  ");
    throw new Error(`${errors.length} task(s) failed:\n  ${sample}`);
  }
}

/** Exact inverse of encodePcmEffect in tools/pcm_effects.mjs (WA2P -> RIFF/WAVE). */
export function decodeWa2p(raw) {
  if (raw.length <= 26 || raw.toString("ascii", 0, 4) !== "WA2P") {
    throw new Error("Invalid WA2P header");
  }
  const size = raw.readUInt32LE(4);
  const start = raw.readUInt32LE(8);
  const frames = raw.readUInt32LE(12);
  const channels = raw.readUInt32LE(16);
  if (size <= raw.length || size > 20 * 1024 * 1024 || start < 44 || frames < 1 ||
      (channels !== 1 && channels !== 2) || start + 2 * frames * channels > size) {
    throw new Error("Invalid WA2P metadata");
  }
  const filtered = inflateSync(raw.subarray(20));
  if (filtered.length !== size) {
    throw new Error(`WA2P inflated length ${filtered.length} !== expected ${size}`);
  }
  if (filtered.toString("ascii", 0, 4) !== "RIFF" ||
      filtered.toString("ascii", 8, 12) !== "WAVE" ||
      filtered.toString("ascii", start - 8, start - 4) !== "data" ||
      filtered.readUInt32LE(start - 4) !== frames * channels * 2) {
    throw new Error("Invalid WAVE framing inside WA2P");
  }
  const wav = Buffer.alloc(size);
  filtered.copy(wav, 0, 0, start);
  const end = start + frames * channels * 2;
  filtered.copy(wav, end, end);
  for (let c = 0; c < channels; c++) {
    const plane = start + 2 * c * frames;
    let prev = 0;
    let prev2 = 0;
    for (let i = 0, p = start + 2 * c; i < frames; i++, p += channels * 2) {
      const z = filtered[plane + i] | (filtered[plane + frames + i] << 8);
      const delta = (z >>> 1) ^ -(z & 1);
      const sample = (2 * prev - prev2 + delta) & 65535;
      const val = c ? (sample + wav.readUInt16LE(p - 2)) & 65535 : sample;
      wav.writeUInt16LE(val, p);
      prev2 = prev;
      prev = sample;
    }
  }
  return wav;
}

function unpackWa2v(raw, expectedFirst, expectedCount, url) {
  const header = 12 + expectedCount * 4;
  if (raw.length < header || raw.length > 384 * 1024 ||
      raw.toString("ascii", 0, 4) !== "WA2V" ||
      raw.readUInt32LE(4) !== expectedFirst ||
      raw.readUInt32LE(8) !== header ||
      raw.readUInt32LE(header - 4) !== raw.length) {
    throw new Error("Invalid WA2V header in " + url);
  }
  const clips = [];
  for (let i = 0; i < expectedCount; i++) {
    const start = raw.readUInt32LE(8 + i * 4);
    const end = raw.readUInt32LE(12 + i * 4);
    if (end <= start + 4 || end > raw.length) {
      throw new Error(`Invalid clip bounds [${start}, ${end}) in ${url}`);
    }
    const clip = raw.subarray(start, end);
    if (clip.toString("ascii", 0, 4) !== "OggS") {
      throw new Error(`Clip ${expectedFirst + i} in ${url} is not OggS`);
    }
    clips.push(clip);
  }
  return clips;
}

async function ensureDownloaded(base, publicDir, urlPath, localRelPath, expectedSha256Base64, stats, timeoutMs = 30000) {
  const dest = join(publicDir, localRelPath);
  const existing = await readIfExists(dest);
  if (existing && expectedSha256Base64 && sha256(existing, "base64") === expectedSha256Base64) {
    stats.skipped++;
    stats.totalBytes += existing.length;
    return existing;
  }
  const buf = await fetchBuffer(base + urlPath, { timeoutMs, expectedSha256Base64 });
  await writeAtomic(dest, buf);
  stats.downloaded++;
  stats.downloadedBytes += buf.length;
  stats.totalBytes += buf.length;
  return buf;
}

function parseArgs(argv) {
  let base = process.env.WA2_LIVE_URL || DEFAULT_BASE;
  let concurrency = DEFAULT_CONCURRENCY;
  for (const arg of argv) {
    if (arg.startsWith("--base=")) base = arg.slice("--base=".length);
    else if (arg.startsWith("--concurrency=")) concurrency = Number(arg.slice("--concurrency=".length));
    else throw new Error("Unknown argument: " + arg);
  }
  if (!base.endsWith("/")) base += "/";
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 64) {
    throw new Error("Invalid concurrency: " + concurrency);
  }
  return { base, concurrency };
}

async function syncManual(base, publicDir, concurrency) {
  const stats = { pages: 0, assets: 0, skipped: 0, strippedBeacons: 0, bytes: 0 };
  const discoveredAssets = new Set();

  await runPool(MANUAL_PAGES, concurrency, async page => {
    const rel = `manual/${page}.htm`;
    const buf = await fetchBuffer(base + rel, { allowMissing: true });
    if (!buf) return;
    const rawHtml = buf.toString("utf8");
    const html = rawHtml.replace(CF_ANALYTICS_RE, "");
    if (html.length !== rawHtml.length) stats.strippedBeacons++;
    const cleanBuf = Buffer.from(html, "utf8");
    await writeAtomic(join(publicDir, rel), cleanBuf);
    stats.pages++;
    stats.bytes += cleanBuf.length;
    for (const match of html.matchAll(/(?:src|href|background)\s*=\s*["']([^"'#?]+)["']/gi)) {
      const ref = match[1].trim();
      if (!ref || /^(?:https?:|mailto:|javascript:|data:|\/)/i.test(ref)) continue;
      const joined = normalize(join("manual", ref)).replace(/\\/g, "/");
      if (!joined.startsWith("manual/") || joined.endsWith(".htm")) continue;
      discoveredAssets.add(joined);
    }
  });

  await runPool([...discoveredAssets].sort(), concurrency, async rel => {
    const dest = join(publicDir, rel);
    const existing = await readIfExists(dest);
    if (existing && existing.length > 0) {
      stats.skipped++;
      stats.bytes += existing.length;
      return;
    }
    const urlPath = rel.split("/").map(encodeURIComponent).join("/");
    const buf = await fetchBuffer(base + urlPath, { allowMissing: true });
    if (!buf) return;
    await writeAtomic(dest, buf);
    stats.assets++;
    stats.bytes += buf.length;
  });

  return stats;
}

async function syncFilm(base, publicDir, concurrency) {
  const indexBuf = await fetchBuffer(base + "film/index.json", { allowMissing: true });
  if (!indexBuf) return null;
  const films = JSON.parse(indexBuf.toString("utf8"));
  const stats = { movies: 0, chunks: 0, downloaded: 0, skipped: 0, downloadedBytes: 0, totalBytes: 0 };

  const tasks = [];
  for (const [id, film] of Object.entries(films)) {
    const count = Math.ceil(film.size / film.chunk);
    if (!Array.isArray(film.integrity) || film.integrity.length !== count) {
      throw new Error(`Invalid film integrity table for ${id}`);
    }
    stats.movies++;
    stats.chunks += count;
    for (let i = 0; i < count; i++) {
      const integrity = film.integrity[i];
      if (typeof integrity !== "string" || !integrity.startsWith("sha256-")) {
        throw new Error(`Invalid film chunk integrity for ${id}/${i}`);
      }
      tasks.push({
        id,
        name: film.name,
        index: i,
        rel: `film/${film.name}/${i}.bin`,
        expectedSize: Math.min(film.chunk, film.size - i * film.chunk),
        expectedHash: integrity.slice(7),
      });
    }
  }

  await runPool(tasks, Math.min(concurrency, 8), async task => {
    const buf = await ensureDownloaded(base, publicDir, task.rel, task.rel, task.expectedHash, stats, 60000);
    if (buf.length !== task.expectedSize) {
      throw new Error(`Film chunk size mismatch for ${task.rel}: ${buf.length} !== ${task.expectedSize}`);
    }
  });

  for (const [id, film] of Object.entries(films)) {
    const assembled = createHash("sha256");
    let total = 0;
    for (let i = 0; i < film.integrity.length; i++) {
      const chunk = await readFile(join(publicDir, `film/${film.name}/${i}.bin`));
      total += chunk.length;
      assembled.update(chunk);
    }
    if (total !== film.size) {
      throw new Error(`Film total size mismatch for ${id}: ${total} !== ${film.size}`);
    }
    const digest = assembled.digest("hex");
    if (film.name !== `mv${id}-${digest.slice(0, 12)}`) {
      throw new Error(`Film digest mismatch for ${id}: ${film.name} vs mv${id}-${digest.slice(0, 12)}`);
    }
  }

  await writeAtomic(join(publicDir, "film/index.json"), indexBuf);
  return stats;
}

async function syncPcmEffects(base, publicDir, manifest, seIndex, concurrency) {
  const effects = manifest.pcmEffects ?? [];
  const stats = { total: effects.length, downloaded: 0, skipped: 0, roundTripped: 0, wavBytes: 0 };

  await runPool(effects, concurrency, async rel => {
    const binKey = "assets/audio/" + rel.slice(0, -4) + ".bin";
    const expectedHash = seIndex[binKey];
    if (!expectedHash) throw new Error("Missing se media index entry for " + binKey);
    const dest = join(publicDir, "assets/audio", rel);

    const existing = await readIfExists(dest);
    if (existing && existing.length >= 44 && existing.toString("ascii", 0, 4) === "RIFF") {
      const reencoded = await encodePcmEffect(existing);
      if (reencoded && sha256(reencoded, "base64") === expectedHash) {
        stats.skipped++;
        stats.roundTripped++;
        stats.wavBytes += existing.length;
        return;
      }
    }

    const raw = await fetchBuffer(base + binKey, { expectedSha256Base64: expectedHash });
    const wav = decodeWa2p(raw);
    const reencoded = await encodePcmEffect(wav);
    if (!reencoded || !decodeWa2p(reencoded).equals(wav)) {
      throw new Error("WA2P lossless round-trip failed for " + rel);
    }
    await writeAtomic(dest, wav);
    stats.downloaded++;
    stats.roundTripped++;
    stats.wavBytes += wav.length;
  });

  return stats;
}

async function syncVoicePacks(base, publicDir, manifest, concurrency) {
  const vp = manifest.voicePacks;
  if (!vp || (vp.version !== 1 && vp.version !== 2)) {
    throw new Error("Missing or unsupported manifest.voicePacks");
  }
  const stats = { ic: 0, root: 0, packsDownloaded: 0, packsSkipped: 0, clipsUnpacked: 0, bytes: 0 };

  for (const scope of ["ic", "root"]) {
    const plan = vp[scope];
    const revisions = vp.revisions?.[scope];
    const packs = [];
    const sections = [];
    let first = 0;

    for (const count of plan) {
      const secIdx = Math.floor(first / SECTION_SIZE);
      if (!sections[secIdx]) sections[secIdx] = [];
      sections[secIdx].push({ first, count });
      if (count > 1) {
        const rev = revisions?.[secIdx];
        const suffix = vp.version === 2 ? `-${count}${rev ? `-${rev}` : ""}` : "";
        const url = `assets/audio/voice/${scope}/p${pad5(first)}${suffix}.bin`;
        packs.push({ scope, first, count, url, secIdx });
      }
      first += count;
    }
    stats[scope] = first;

    // Determine which sections already match their cryptographic revision on disk.
    const verifiedSections = new Set();
    if (revisions) {
      await runPool(sections.map((groups, secIdx) => ({ groups, secIdx })), concurrency, async ({ groups, secIdx }) => {
        const digests = [];
        for (const g of groups) {
          for (let i = 0; i < g.count; i++) {
            const clip = await readIfExists(join(publicDir, `assets/audio/voice/${scope}/v${pad5(g.first + i)}.ogg`));
            if (!clip || clip.length < 4 || clip.toString("ascii", 0, 4) !== "OggS") return;
            digests.push(sha256(clip));
          }
        }
        const computed = sha256(Buffer.concat(digests), "hex").slice(0, 16);
        if (computed === revisions[secIdx]) verifiedSections.add(secIdx);
      });
    }

    const pendingPacks = packs.filter(p => !verifiedSections.has(p.secIdx));
    stats.packsSkipped += packs.length - pendingPacks.length;

    await runPool(pendingPacks, concurrency, async pack => {
      const raw = await fetchBuffer(base + pack.url);
      const clips = unpackWa2v(raw, pack.first, pack.count, pack.url);
      for (let i = 0; i < clips.length; i++) {
        const dest = join(publicDir, `assets/audio/voice/${scope}/v${pad5(pack.first + i)}.ogg`);
        await writeAtomic(dest, clips[i]);
        stats.clipsUnpacked++;
        stats.bytes += clips[i].length;
      }
      stats.packsDownloaded++;
    });

    // Final verification: contiguous v00000..v(N-1).ogg, non-empty OggS, and exact section revision hashes.
    const dir = join(publicDir, `assets/audio/voice/${scope}`);
    const entries = (await readdir(dir)).filter(f => /^v\d{5}\.ogg$/.test(f)).sort();
    if (entries.length !== first) {
      throw new Error(`Voice count mismatch in ${scope}: expected ${first}, found ${entries.length}`);
    }
    for (let id = 0; id < first; id++) {
      if (entries[id] !== `v${pad5(id)}.ogg`) {
        throw new Error(`Voice gap in ${scope} at id ${id}: found ${entries[id]}`);
      }
    }
    if (revisions) {
      await runPool(sections.map((groups, secIdx) => ({ groups, secIdx })), concurrency, async ({ groups, secIdx }) => {
        if (verifiedSections.has(secIdx)) return;
        const digests = [];
        for (const g of groups) {
          for (let i = 0; i < g.count; i++) {
            const clip = await readFile(join(dir, `v${pad5(g.first + i)}.ogg`));
            if (!clip.length || clip.toString("ascii", 0, 4) !== "OggS") {
              throw new Error(`Invalid voice clip ${scope}/v${pad5(g.first + i)}.ogg`);
            }
            digests.push(sha256(clip));
          }
        }
        const computed = sha256(Buffer.concat(digests), "hex").slice(0, 16);
        if (computed !== revisions[secIdx]) {
          throw new Error(`Voice section revision mismatch in ${scope}[${secIdx}]: ${computed} !== ${revisions[secIdx]}`);
        }
      });
    }
  }

  return stats;
}

async function restoreAudioAliases(publicDir, manifest) {
  const aliases = Object.entries(manifest.audioAliases ?? {});
  const stats = { total: aliases.length, linked: 0, copied: 0, skipped: 0 };

  for (const [aliasRel, targetRel] of aliases) {
    const src = join(publicDir, "assets/audio", targetRel);
    const dst = join(publicDir, "assets/audio", aliasRel);
    const srcStat = await stat(src);
    await mkdir(dirname(dst), { recursive: true });

    let existingStat = null;
    try {
      existingStat = await stat(dst);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }

    if (existingStat) {
      if (existingStat.ino === srcStat.ino && existingStat.dev === srcStat.dev) {
        stats.skipped++;
        continue;
      }
      if (existingStat.size === srcStat.size && (await readFile(dst)).equals(await readFile(src))) {
        stats.skipped++;
        continue;
      }
      await unlink(dst);
    }

    try {
      await link(src, dst);
      stats.linked++;
    } catch {
      await copyFile(src, dst);
      stats.copied++;
    }
  }

  return stats;
}

function buildSourceManifest(liveManifest) {
  const clean = {};
  for (const [key, value] of Object.entries(liveManifest)) {
    if (!BUILD_ONLY_MANIFEST_KEYS.has(key)) clean[key] = value;
  }
  return clean;
}

async function main() {
  const started = Date.now();
  const { base, concurrency } = parseArgs(process.argv.slice(2));
  const publicDir = fileURLToPath(new URL("../public", import.meta.url));
  console.log(`Syncing live assets from ${base} -> ${publicDir} (concurrency=${concurrency})`);

  // 1. Fetch manifest and all media indexes.
  const manifestBuf = await fetchBuffer(base + "data/manifest.json");
  const manifest = JSON.parse(manifestBuf.toString("utf8"));
  if (!manifest?.scripts || !manifest?.mediaIndexes) {
    throw new Error("Incomplete live manifest.json");
  }
  trimSceneManifest(manifest);
  const indexEntries = Object.entries(manifest.mediaIndexes);
  const mediaIndexes = {};
  await runPool(indexEntries, concurrency, async ([section, hash]) => {
    const raw = await fetchBuffer(`${base}data/media-${hash}.json`, { expectedSha256Hex: hash });
    mediaIndexes[section] = JSON.parse(raw.toString("utf8"));
  });
  console.log(`Fetched manifest (build=${manifest.build}) and ${indexEntries.length} verified media indexes`);

  // 2. Download integrity-checked scripts & scenarios.
  const integrityItems = Object.entries(manifest.integrity ?? {});
  const scriptStats = { downloaded: 0, skipped: 0, downloadedBytes: 0, totalBytes: 0 };
  await runPool(integrityItems, concurrency, async ([rel, expectedIntegrity]) => {
    if (!expectedIntegrity.startsWith("sha256-")) {
      throw new Error(`Unsupported integrity format for ${rel}: ${expectedIntegrity}`);
    }
    const rev = manifest.scriptRevisions?.[rel];
    const liveRel = rev ? rel.replace(/\.txt$/, `.${rev}.txt`) : rel;
    await ensureDownloaded(base, publicDir, "data/" + liveRel, "data/" + rel, expectedIntegrity.slice(7), scriptStats);
  });
  console.log(`Scripts & scenarios: ${integrityItems.length} verified (${scriptStats.downloaded} downloaded, ${scriptStats.skipped} cached)`);

  // 3. Download metadata & extras (glyphboxes, fontmap, favicon, manual).
  const extras = [
    { rel: "data/glyphboxes.json", validate: buf => JSON.parse(buf.toString("utf8")) },
    { rel: "data/fontmap.json", validate: buf => JSON.parse(buf.toString("utf8")) },
    { rel: "favicon.png", validate: buf => { if (!buf.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))) throw new Error("Invalid favicon.png"); } },
  ];
  const extrasFound = [];
  for (const item of extras) {
    const buf = await fetchBuffer(base + item.rel, { allowMissing: true });
    if (!buf) continue;
    item.validate(buf);
    await writeAtomic(join(publicDir, item.rel), buf);
    extrasFound.push(`${item.rel} (${buf.length} B)`);
  }
  const manualStats = await syncManual(base, publicDir, concurrency);
  console.log(`Extras: ${extrasFound.join(", ")}; manual: ${manualStats.pages} pages (${manualStats.strippedBeacons} beacons stripped), ${manualStats.assets} new + ${manualStats.skipped} cached assets`);

  // 3b. Download optional high-bitrate film/ streams if present.
  const filmStats = await syncFilm(base, publicDir, concurrency);
  if (filmStats) {
    console.log(
      `Film streams: ${filmStats.movies} movies, ${filmStats.chunks} chunks (${filmStats.downloaded} downloaded, ${filmStats.skipped} cached, ${(filmStats.totalBytes / 1048576).toFixed(1)} MiB)`
    );
  }

  // 4. Download source media files (filtering out all build-generated artifacts).
  const derivedFiles = new Set([
    ...(manifest.losslessPlates ?? []).map(p => p.slice(0, -4) + ".webp"),
    ...Object.values(manifest.titleAssets ?? {}),
    ...(manifest.skyPatch ? [manifest.skyPatch] : []),
    ...Object.values(manifest.pcmStreams ?? {}).map(s => s.path),
  ]);
  const pcmEffectBins = new Set((manifest.pcmEffects ?? []).map(p => "assets/audio/" + p.slice(0, -4) + ".bin"));

  const mediaSummary = {};
  for (const [section, index] of Object.entries(mediaIndexes)) {
    if (SKIP_MEDIA_SECTIONS.has(section)) {
      console.log(`Skipping build-generated media section: ${section} (${Object.keys(index).length} entries)`);
      continue;
    }
    const items = [];
    let skippedDerived = 0;
    for (const [urlKey, hash] of Object.entries(index)) {
      const localRel = decodeRelPath(urlKey);
      if (derivedFiles.has(localRel) || derivedFiles.has(urlKey)) {
        skippedDerived++;
        continue;
      }
      if (section === "se" && pcmEffectBins.has(localRel)) {
        continue; // Handled in WA2P decode step.
      }
      items.push({ urlKey, localRel, hash });
    }
    const secStats = { downloaded: 0, skipped: 0, downloadedBytes: 0, totalBytes: 0 };
    const timeoutMs = section === "movies" ? 120000 : 30000;
    await runPool(items, section === "movies" ? Math.min(concurrency, 6) : concurrency, async item => {
      await ensureDownloaded(base, publicDir, item.urlKey, item.localRel, item.hash, secStats, timeoutMs);
    });
    mediaSummary[section] = { count: items.length, skippedDerived, ...secStats };
    console.log(
      `Media [${section}]: ${items.length} files (${secStats.downloaded} downloaded, ${secStats.skipped} cached, ${skippedDerived} derived skipped, ${(secStats.totalBytes / 1048576).toFixed(1)} MiB)`
    );
  }

  // 5. Decode WA2P PCM effects -> RIFF/WAVE .ogg files.
  const pcmStats = await syncPcmEffects(base, publicDir, manifest, mediaIndexes.se, concurrency);
  console.log(
    `WA2P PCM effects: ${pcmStats.total} decoded & round-trip verified (${pcmStats.downloaded} downloaded, ${pcmStats.skipped} cached, ${(pcmStats.wavBytes / 1048576).toFixed(1)} MiB)`
  );

  // 6. Unpack WA2V voice packs and verify contiguous voice banks + section revisions.
  const voiceStats = await syncVoicePacks(base, publicDir, manifest, concurrency);
  console.log(
    `WA2V voice banks: ic=${voiceStats.ic} root=${voiceStats.root} (${voiceStats.packsDownloaded} packs downloaded, ${voiceStats.packsSkipped} skipped, ${voiceStats.clipsUnpacked} clips unpacked)`
  );

  // 7. Restore deduplicated audio aliases.
  const aliasStats = await restoreAudioAliases(publicDir, manifest);
  console.log(
    `Audio aliases: ${aliasStats.total} restored (${aliasStats.linked} hardlinked, ${aliasStats.copied} copied, ${aliasStats.skipped} already present)`
  );

  // 8. Write clean source public/data/manifest.json.
  const sourceManifest = buildSourceManifest(manifest);
  const manifestJson = Buffer.from(JSON.stringify(sourceManifest));
  await writeAtomic(join(publicDir, "data/manifest.json"), manifestJson);
  await removeLegacyScripts(publicDir);
  console.log(`Wrote clean public/data/manifest.json (${manifestJson.length} B, keys: ${Object.keys(sourceManifest).join(", ")})`);

  const elapsed = ((Date.now() - started) / 1000).toFixed(1);
  console.log(`Sync completed cleanly in ${elapsed}s`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch(error => {
    console.error("Sync failed:", error);
    process.exit(1);
  });
}
