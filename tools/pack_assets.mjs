/** Pack gitignored public/ game assets into a deduplicated .tar.zst archive with HD movies. */
import { checkSceneManifest } from "./scene_manifest.mjs";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { copyFile, link, mkdir, mkdtemp, readFile, readdir, rename, rm, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PUBLIC_DIR = join(REPO_ROOT, "public");
const DEFAULT_OUT = resolve(REPO_ROOT, "../wa2web-assets.tar.zst");
const SOURCE_ROOTS = ["assets", "data", "manual", "favicon.png"];
const TRACKED_SHELL_FILES = new Set([
  "_routes.json",
  "app.webmanifest",
  "sw.js",
  "third-party-audio.txt",
  "vorbis-worker-source.zip",
]);

function parseArgs(argv) {
  let outPath = DEFAULT_OUT;
  let level = 6;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--out") outPath = resolve(argv[++i]);
    else if (arg.startsWith("--out=")) outPath = resolve(arg.slice("--out=".length));
    else if (arg === "--level") level = Number(argv[++i]);
    else if (arg.startsWith("--level=")) level = Number(arg.slice("--level=".length));
    else throw new Error("Unknown argument: " + arg);
  }
  if (!Number.isInteger(level) || level < 1 || level > 19) {
    throw new Error("Invalid zstd compression level: " + level);
  }
  return { outPath, level };
}

function hashFile(filePath) {
  return new Promise((resolveHash, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(filePath);
    stream.on("data", chunk => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolveHash(hash.digest("hex")));
  });
}

async function walkSorted(baseDir, relDir, out = []) {
  const full = relDir ? join(baseDir, relDir) : baseDir;
  const entries = (await readdir(full, { withFileTypes: true }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const entry of entries) {
    const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
    if (entry.isDirectory()) await walkSorted(baseDir, rel, out);
    else if (entry.isFile()) out.push(rel);
    else throw new Error("Unexpected non-file entry in public/: " + rel);
  }
  return out;
}

async function linkOrCopy(src, dst) {
  await mkdir(dirname(dst), { recursive: true });
  try {
    await link(src, dst);
  } catch (error) {
    if (error.code === "EXDEV" || error.code === "EPERM" || error.code === "EMLINK") {
      await copyFile(src, dst);
    } else {
      throw error;
    }
  }
}

async function reassembleFilmMovie(id, film, destPath) {
  await mkdir(dirname(destPath), { recursive: true });
  const hash = createHash("sha256");
  const out = createWriteStream(destPath);
  let total = 0;

  try {
    for (let i = 0; i < film.integrity.length; i++) {
      const chunkPath = join(PUBLIC_DIR, "film", film.name, `${i}.bin`);
      const chunk = await readFile(chunkPath);
      const expected = film.integrity[i];
      const actual = "sha256-" + createHash("sha256").update(chunk).digest("base64");
      if (actual !== expected) {
        throw new Error(`Film chunk integrity mismatch: ${chunkPath}`);
      }
      hash.update(chunk);
      total += chunk.length;
      if (!out.write(chunk)) {
        await new Promise(resolveDrain => out.once("drain", resolveDrain));
      }
    }
    await new Promise((resolveEnd, rejectEnd) => {
      out.on("error", rejectEnd);
      out.end(resolveEnd);
    });
  } catch (error) {
    out.destroy();
    throw error;
  }

  if (total !== film.size) {
    throw new Error(`Reassembled film size mismatch for ${id}: ${total} !== ${film.size}`);
  }
  const digest = hash.digest("hex");
  if (film.name !== `mv${id}-${digest.slice(0, 12)}`) {
    throw new Error(`Reassembled film digest mismatch for ${id}: ${film.name} vs mv${id}-${digest.slice(0, 12)}`);
  }
  return { size: total, digest };
}

function runTarZstd(stageDir, entries, tmpOut, level) {
  return new Promise((resolveRun, rejectRun) => {
    const args = [
      "--sort=name",
      `--use-compress-program=zstd -T0 -${level}`,
      "-cf",
      tmpOut,
      "-C",
      stageDir,
      ...entries,
    ];
    const child = spawn("tar", args, { stdio: ["ignore", "inherit", "pipe"] });
    let stderr = "";
    child.stderr.on("data", d => { stderr += d.toString(); });
    child.on("error", rejectRun);
    child.on("exit", code => {
      if (code === 0) resolveRun();
      else rejectRun(new Error(`tar exited with code ${code}: ${stderr.trim()}`));
    });
  });
}

async function main() {
  const started = Date.now();
  const { outPath, level } = parseArgs(process.argv.slice(2));
  const manifest = JSON.parse(await readFile(join(PUBLIC_DIR, "data/manifest.json"), "utf8"));

  checkSceneManifest(manifest);
  let filmCatalog = null;
  try {
    filmCatalog = JSON.parse(await readFile(join(PUBLIC_DIR, "film/index.json"), "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }

  const stageDir = await mkdtemp(join(REPO_ROOT, ".wa2-pack-stage-"));
  const tmpOut = `${outPath}.${process.pid}.tmp`;

  try {
    const replacedMovies = new Set();
    const hashToCanonical = new Map();
    const inodeToHash = new Map();

    let totalFiles = 0;
    let uniqueFiles = 0;
    let hardlinkedFiles = 0;
    let uniqueBytes = 0;
    let dedupSavedBytes = 0;
    let replacedFallbackBytes = 0;
    let hdMoviesBytes = 0;

    // 1. Reassemble high-bitrate CRF-16 film/ movies directly into staged assets/movies/.
    if (filmCatalog) {
      for (const [id, film] of Object.entries(filmCatalog).sort(([a], [b]) => a.localeCompare(b))) {
        const targetRel = manifest.movies?.[id] ?? manifest.movies?.["ic" + id];
        if (!targetRel) throw new Error(`No manifest.movies target for film id ${id}`);
        replacedMovies.add(targetRel);

        const fallbackStat = await stat(join(PUBLIC_DIR, targetRel));
        replacedFallbackBytes += fallbackStat.size;

        const destPath = join(stageDir, targetRel);
        const { size, digest } = await reassembleFilmMovie(id, film, destPath);
        hashToCanonical.set(digest, destPath);
        totalFiles++;
        uniqueFiles++;
        uniqueBytes += size;
        hdMoviesBytes += size;
        console.log(`HD movie ${id} -> ${targetRel} (${(size / 1048576).toFixed(1)} MiB, replaced ${(fallbackStat.size / 1048576).toFixed(1)} MiB fallback)`);
      }
    }

    // 2. Stage all remaining gitignored source files with SHA-256 hardlink deduplication.
    const topEntries = [];
    for (const root of SOURCE_ROOTS) {
      if (TRACKED_SHELL_FILES.has(root)) throw new Error("Refusing to pack tracked file: " + root);
      const srcRoot = join(PUBLIC_DIR, root);
      const st = await stat(srcRoot);
      topEntries.push(root);

      const relFiles = st.isDirectory() ? await walkSorted(PUBLIC_DIR, root) : [root];
      for (const rel of relFiles) {
        if (replacedMovies.has(rel)) continue;
        if (rel.startsWith("data/scripts/") && !rel.startsWith("data/scripts/root/")) throw new Error("Unexpected script: " + rel);
        const srcPath = join(PUBLIC_DIR, rel);
        const dstPath = join(stageDir, rel);
        const fstat = await stat(srcPath);
        const inodeKey = `${fstat.dev}:${fstat.ino}`;

        let digest = inodeToHash.get(inodeKey);
        if (!digest) {
          digest = await hashFile(srcPath);
          inodeToHash.set(inodeKey, digest);
        }

        totalFiles++;
        const canonical = hashToCanonical.get(digest);
        if (canonical) {
          await linkOrCopy(canonical, dstPath);
          hardlinkedFiles++;
          dedupSavedBytes += fstat.size;
        } else {
          await linkOrCopy(srcPath, dstPath);
          hashToCanonical.set(digest, dstPath);
          uniqueFiles++;
          uniqueBytes += fstat.size;
        }
      }
    }

    console.log(
      `Staged ${totalFiles} files (${uniqueFiles} unique = ${(uniqueBytes / 1048576).toFixed(1)} MiB, ` +
      `${hardlinkedFiles} hardlinks saving ${(dedupSavedBytes / 1048576).toFixed(1)} MiB, ` +
      `dropped ${replacedMovies.size} fallback MP4s = ${(replacedFallbackBytes / 1048576).toFixed(1)} MiB)`
    );

    // 3. Compress staged tree atomically with tar + zstd.
    await mkdir(dirname(outPath), { recursive: true });
    console.log(`Creating ${outPath} (zstd -T0 -${level})...`);
    await runTarZstd(stageDir, topEntries, tmpOut, level);
    await rename(tmpOut, outPath);

    const outStat = await stat(outPath);
    const elapsed = ((Date.now() - started) / 1000).toFixed(1);
    console.log(
      `Packed ${outPath}: ${(outStat.size / 1048576).toFixed(1)} MiB ` +
      `(HD movies ${(hdMoviesBytes / 1048576).toFixed(1)} MiB, ratio ${((outStat.size / uniqueBytes) * 100).toFixed(1)}%) in ${elapsed}s`
    );
  } catch (error) {
    await rm(tmpOut, { force: true }).catch(() => {});
    throw error;
  } finally {
    await rm(stageDir, { recursive: true, force: true });
  }
}

main().catch(error => {
  console.error("Pack failed:", error);
  process.exit(1);
});
