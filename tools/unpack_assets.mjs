/** Safely extract a deduplicated wa2web-assets.tar.zst archive into public/. */
import { spawn } from "node:child_process";
import { trimExtractedScripts } from "./scene_manifest.mjs";
import { mkdir, stat } from "node:fs/promises";
import { dirname, isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_IN = resolve(REPO_ROOT, "../wa2web-assets.tar.zst");
const DEFAULT_DEST = resolve(REPO_ROOT, "public");
const ALLOWED_PREFIXES = ["assets/", "data/", "manual/"];
const ALLOWED_EXACT = new Set(["assets", "data", "manual", "favicon.png"]);
const TRACKED_SHELL_FILES = new Set([
  "_routes.json",
  "app.webmanifest",
  "sw.js",
  "third-party-audio.txt",
  "vorbis-worker-source.zip",
]);

function parseArgs(argv) {
  let inPath = DEFAULT_IN;
  let destDir = DEFAULT_DEST;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--in") inPath = resolve(argv[++i]);
    else if (arg.startsWith("--in=")) inPath = resolve(arg.slice("--in=".length));
    else if (arg === "--dest") destDir = resolve(argv[++i]);
    else if (arg.startsWith("--dest=")) destDir = resolve(arg.slice("--dest=".length));
    else throw new Error("Unknown argument: " + arg);
  }
  return { inPath, destDir };
}

function runCommand(cmd, args, captureStdout = false) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(cmd, args, {
      stdio: ["ignore", captureStdout ? "pipe" : "inherit", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    if (captureStdout) child.stdout.on("data", d => { stdout += d.toString(); });
    child.stderr.on("data", d => { stderr += d.toString(); });
    child.on("error", rejectRun);
    child.on("exit", code => {
      if (code === 0) resolveRun(stdout);
      else rejectRun(new Error(`${cmd} exited with code ${code}: ${stderr.trim()}`));
    });
  });
}

function validateEntry(rawPath) {
  const clean = rawPath.replace(/\/+$/, "");
  if (!clean || isAbsolute(clean) || clean.startsWith("/") || clean.includes("\\")) {
    throw new Error("Unsafe archive path: " + rawPath);
  }
  const segments = clean.split("/");
  if (segments.some(seg => !seg || seg === "." || seg === "..")) {
    throw new Error("Unsafe archive path segment: " + rawPath);
  }
  if (TRACKED_SHELL_FILES.has(clean)) {
    throw new Error("Archive must not overwrite tracked shell file: " + rawPath);
  }
  if (!ALLOWED_EXACT.has(clean) && !ALLOWED_PREFIXES.some(p => clean.startsWith(p))) {
    throw new Error("Unexpected archive entry outside asset tree: " + rawPath);
  }
}

async function main() {
  const started = Date.now();
  const { inPath, destDir } = parseArgs(process.argv.slice(2));
  const archiveStat = await stat(inPath);

  console.log(`Inspecting ${inPath} (${(archiveStat.size / 1048576).toFixed(1)} MiB)...`);
  const listing = await runCommand("tar", ["--use-compress-program=zstd -d", "-tf", inPath], true);
  const entries = listing.split(/\r?\n/).filter(Boolean);
  if (!entries.length) throw new Error("Archive is empty");
  for (const entry of entries) validateEntry(entry);

  await mkdir(destDir, { recursive: true });
  console.log(`Extracting ${entries.length} verified entries -> ${destDir}...`);
  await runCommand("tar", ["--use-compress-program=zstd -d", "-xf", inPath, "-C", destDir]);
  await trimExtractedScripts(destDir);

  const elapsed = ((Date.now() - started) / 1000).toFixed(1);
  console.log(`Unpacked ${entries.length} entries cleanly in ${elapsed}s`);
}

main().catch(error => {
  console.error("Unpack failed:", error);
  process.exit(1);
});
