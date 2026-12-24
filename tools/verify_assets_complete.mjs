/** Audit static paths and scenario references in public/. */
import { manifest } from "./check_scenes.mjs";
import { assetScope, bgUrl, spriteUrl, musicUrls, soundUrl, movieUrl, voiceUrl } from "../src/output/io/manifest.ts";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PUBLIC_DIR = join(REPO_ROOT, "public");

function walkFiles(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, out);
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

/** Layer 1: Static code & HTML asset path audit. */
function runLayer1() {
  console.log("=== LAYER 1: Static Code & HTML Asset Path Audit ===");
  const codeFiles = [
    ...walkFiles(join(REPO_ROOT, "src")),
    join(REPO_ROOT, "index.html"),
    join(REPO_ROOT, "vite.config.ts"),
  ];
  const explicitPaths = new Set(["third-party-audio.txt", "vorbis-worker-source.zip"]);
  const dynamicFamilies = new Set();

  // Match quoted paths starting with known asset/data/manual/root prefixes.
  const quotedPathRe = /["'`](?:\.?\/)?((?:assets|data|manual)\/[A-Za-z0-9_./%\u3000-\u9fff-]+\.[a-z0-9]{2,5}|favicon\.png|app\.webmanifest|third-party-audio\.txt|vorbis-worker-source\.zip)["'`]/gi;

  for (const file of codeFiles) {
    const text = readFileSync(file, "utf8");
    for (const match of text.matchAll(quotedPathRe)) {
      const p = match[1];
      if (p.includes("${") || p.includes("..")) continue;
      explicitPaths.add(p);
    }
    if (/assets\/bgs\//.test(text)) dynamicFamilies.add("assets/bgs/{bak,ic_bak,ic,root,patch}/*.png");
    if (/assets\/sprites\//.test(text)) dynamicFamilies.add("assets/sprites/{ic,root}/*.png");
    if (/assets\/audio\/bgm\//.test(text)) dynamicFamilies.add("assets/audio/bgm/{ic,root}/bgm*.ogg");
    if (/assets\/audio\/se\//.test(text)) dynamicFamilies.add("assets/audio/se/{ic,root}/se*.ogg");
    if (/assets\/audio\/voice\//.test(text)) dynamicFamilies.add("assets/audio/voice/{ic,root}/v*.ogg");
    if (/assets\/movies\//.test(text)) dynamicFamilies.add("assets/movies/*.mp4");
    if (/assets\/fonts\//.test(text)) dynamicFamilies.add("assets/fonts/*.png");
    if (/data\/scripts\//.test(text)) dynamicFamilies.add("data/scripts/root/*.txt");
    if (/data\/scenario\//.test(text)) dynamicFamilies.add("data/scenario/*.json");
    if (/manual\//.test(text)) dynamicFamilies.add("manual/*.htm & manual/image/*");
  }

  // Scan public/manual/*.htm for all local src/href/background references.
  const manualDir = join(PUBLIC_DIR, "manual");
  for (const file of readdirSync(manualDir).filter(f => f.endsWith(".htm")).sort()) {
    const html = readFileSync(join(manualDir, file), "utf8");
    for (const match of html.matchAll(/(?:src|href|background)\s*=\s*["']([^"'#?]+)["']/gi)) {
      const ref = match[1].trim();
      if (!ref || /^(?:https?:|mailto:|javascript:|data:|\/)/i.test(ref)) continue;
      explicitPaths.add(normalize(join("manual", ref)).replace(/\\/g, "/"));
    }
  }

  const missing = [];
  for (const p of [...explicitPaths].sort()) {
    const local = p === "index.html" ? join(REPO_ROOT, p) : join(PUBLIC_DIR, p);
    if (!existsSync(local)) missing.push(p);
  }

  console.log(`Scanned ${codeFiles.length} code/config files + manual/*.htm`);
  console.log(`Explicit static paths verified: ${explicitPaths.size}, missing: ${missing.length}`);
  if (missing.length) console.log("  MISSING:", missing);
  console.log(`Dynamic path families covered (${dynamicFamilies.size}):`);
  for (const fam of [...dynamicFamilies].sort()) console.log(`  - ${fam}`);
  return { explicitCount: explicitPaths.size, missing, dynamicFamilies: dynamicFamilies.size };
}

/** Layer 2: Manifest & all-scenario reverse reference check. */
function runLayer2() {
  console.log("\n=== LAYER 2: Manifest & All-Scenario Reverse Reference Check ===");
  const m = manifest;

  // Part A: Every resource registered in public/data/manifest.json exists and is non-empty.
  let manifestChecked = 0;
  const manifestMissing = [];
  const checkPublic = rel => {
    manifestChecked++;
    const full = join(PUBLIC_DIR, rel);
    if (!existsSync(full) || statSync(full).size === 0) manifestMissing.push(rel);
  };

  for (const path of Object.keys(m.integrity)) checkPublic("data/" + path);
  for (const rel of Object.values(m.movies)) if (rel) {
    if (!/^assets\/movies\/[^/]+\.mp4$/.test(rel)) throw new Error("Invalid movie path: " + rel);
    checkPublic(rel);
  }
  for (const [scope, names] of Object.entries(m.sprites)) {
    for (const name of names) checkPublic(`assets/sprites/${scope}/${name}.png`);
  }
  for (const [scope, names] of Object.entries(m.bgs)) {
    for (const name of names) checkPublic(`assets/bgs/${scope}/${name}.png`);
  }
  for (const [scope, tracks] of Object.entries(m.sound.bgm)) {
    for (const files of Object.values(tracks)) {
      for (const stem of files) checkPublic(`assets/audio/bgm/${scope}/${stem}.ogg`);
    }
  }
  for (const [scope, effects] of Object.entries(m.sound.se)) {
    for (const stem of Object.values(effects)) checkPublic(`assets/audio/se/${scope}/${stem}.ogg`);
  }
  if (m.sound.sample) checkPublic(`assets/audio/voice/${m.sound.sample}.ogg`);
  console.log(`Manifest-registered resources: checked=${manifestChecked}, missing=${manifestMissing.length}`);
  if (manifestMissing.length) console.log("  MISSING:", manifestMissing.slice(0, 10));

  // Part B: Reverse-check every op across all scenario/*.json files.
  const refCounts = { bg: 0, sprite: 0, bgm: 0, se: 0, voice: 0, movie: 0 };
  const unresolved = new Map();

  const scenarioDir = join(PUBLIC_DIR, "data/scenario");
  const scenarioFiles = readdirSync(scenarioDir).filter(f => f.endsWith(".json")).sort();
  for (const file of scenarioFiles) {
    const sceneId = file.slice(0, -5);
    const scope = assetScope(m, sceneId);
    const { ops, visuals, audioBefore } = JSON.parse(readFileSync(join(scenarioDir, file), "utf8"));
    for (const rec of Object.values(visuals ?? {}).flat()) ops.push({ rec });
    for (const rec of Object.values(audioBefore ?? {}).flat()) ops.push({ rec });
    for (const op of ops) {
      if (op.t === "movie") {
        refCounts.movie++;
        const rel = movieUrl(m, op.id * 10);
        if (!rel || !existsSync(join(PUBLIC_DIR, rel))) {
          unresolved.set(`movie:${op.id}`, { kind: "movie", ref: String(op.id), scene: sceneId, candidate: rel || `assets/movies/mv${String(op.id).padStart(3, "0")}.mp4` });
        }
        continue;
      }
      const rec = op.rec;
      if (!rec) continue;
      if (rec.ev === "img") {
        for (const list of [rec.stems, rec.alternateStems]) {
          if (!Array.isArray(list) || !list.length) continue;
          refCounts.bg++;
          const resolved = list.map(s => bgUrl(m, scope, s)).find(Boolean);
          if (!resolved || !existsSync(join(PUBLIC_DIR, decodeURIComponent(resolved)))) {
            const key = `bg:${scope}:${list.join("|")}`;
            if (!unresolved.has(key)) unresolved.set(key, { kind: "bg", ref: list.join("|"), scene: sceneId, candidate: `assets/bgs/${scope}/${list[0]}.png` });
          }
        }
      } else if (rec.ev === "spr" && rec.file) {
        refCounts.sprite++;
        const rel = spriteUrl(m, scope, rec.file.replace(/\.tga$/i, ""));
        if (!rel || !existsSync(join(PUBLIC_DIR, decodeURIComponent(rel)))) {
          const key = `spr:${rec.file}`;
          if (!unresolved.has(key)) unresolved.set(key, { kind: "sprite", ref: rec.file, scene: sceneId, candidate: `assets/sprites/root/${rec.file.replace(/\.tga$/i, "")}.png` });
        }
      } else if (rec.ev === "bgm" && rec.track !== undefined) {
        refCounts.bgm++;
        const rels = musicUrls(m, scope, rec.track);
        if (!rels.length || rels.some(r => !existsSync(join(PUBLIC_DIR, r)))) {
          const key = `bgm:${scope}:${rec.track}`;
          if (!unresolved.has(key)) unresolved.set(key, { kind: "bgm", ref: String(rec.track), scene: sceneId, candidate: rels?.[0] || null });
        }
      } else if ((rec.ev === "se" || rec.ev === "seCh") && rec.id !== undefined) {
        refCounts.se++;
        const rel = soundUrl(m, scope, rec.id);
        if (!rel || !existsSync(join(PUBLIC_DIR, rel))) {
          const key = `se:${scope}:${rec.id}`;
          if (!unresolved.has(key)) unresolved.set(key, { kind: "se", ref: String(rec.id), scene: sceneId, candidate: rel || null });
        }
      } else if (rec.ev === "voice") {
        refCounts.voice++;
        const rel = voiceUrl(rec.clip);
        if (!rel || !existsSync(join(PUBLIC_DIR, rel))) {
          const key = `voice:${rec.clip}`;
          if (!unresolved.has(key)) unresolved.set(key, { kind: "voice", ref: rec.clip, scene: sceneId, candidate: rel });
        }
      }
    }
  }

  const totalRefs = Object.values(refCounts).reduce((a, b) => a + b, 0);
  console.log(`Scenario ops scanned (${scenarioFiles.length} scenes): ${totalRefs} total refs`, refCounts);
  console.log(`Unresolved unique refs: ${unresolved.size}`);
  for (const item of unresolved.values()) {
    console.log("  UNRESOLVED", item);
  }
  return { manifestChecked, manifestMissing, refCounts, totalRefs, unresolved: [...unresolved.values()] };
}

async function main() {
  const l1 = runLayer1();
  const l2 = runLayer2();

  const hardFailures = [];
  if (l1.missing.length) hardFailures.push(`Layer 1 missing paths: ${l1.missing.length}`);
  if (l2.unresolved.length) hardFailures.push(`Layer 2 unresolved references: ${l2.unresolved.length}`);
  if (l2.manifestMissing.length) hardFailures.push(`Layer 2 manifest missing: ${l2.manifestMissing.length}`);

  console.log("\n=== AUDIT SUMMARY ===");
  if (hardFailures.length) {
    console.error("FAILURES:", hardFailures);
    process.exit(1);
  }
  console.log("PASS: no missing assets or unresolved scenario references");
}

main().catch(err => {
  console.error("Audit error:", err);
  process.exit(1);
});
