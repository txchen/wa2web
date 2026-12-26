import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, normalize } from "node:path";
import { calendarFiles } from "../../src/core/calendar.ts";
import { interludeAssets, interludePlan } from "../../src/core/interludeScript.ts";
import { maskName } from "../../src/core/mask.ts";
import { assetScope, movieUrl, musicUrls, soundUrl, voiceUrl, type Manifest } from "../../src/core/media.ts";
import { weatherSheets } from "../../src/core/weather.ts";
import { bgUrl, spriteUrl } from "../../src/output/io/manifest.ts";

function walkRelFiles(baseDir: string, relDir = "", out: string[] = []): string[] {
  const full = relDir ? join(baseDir, relDir) : baseDir;
  if (!existsSync(full)) return out;
  const entries = readdirSync(full, { withFileTypes: true }).sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
  );
  for (const entry of entries) {
    const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
    if (entry.isDirectory()) walkRelFiles(baseDir, rel, out);
    else if (entry.isFile()) out.push(rel);
  }
  return out;
}

function decodeRel(url: string | null | undefined): string | null {
  if (!url) return null;
  const clean = url.split(/[?#]/, 1)[0].replace(/^\/+/, "");
  try {
    return decodeURIComponent(clean);
  } catch {
    return clean;
  }
}

export interface ReachabilityResult {
  reachable: Set<string>;
  allPublicFiles: string[];
  pruned: string[];
}

export function collectReachableAssets(
  repoRoot: string,
  publicDir: string,
  manifest: Manifest,
  options: { drop480p?: boolean } = {},
): ReachabilityResult {
  const allPublicFiles = walkRelFiles(publicDir);
  const publicSet = new Set(allPublicFiles);
  const reachable = new Set<string>();

  const add = (url: string | null | undefined) => {
    const rel = decodeRel(url);
    if (rel && publicSet.has(rel)) reachable.add(rel);
  };

  // 1. All data/**, manual/**, root shell files, and assets/bgs/patch/**.
  for (const rel of allPublicFiles) {
    if (
      rel.startsWith("data/") ||
      rel.startsWith("manual/") ||
      /^assets\/(?:sys|title|fonts)\//.test(rel) ||
      rel.startsWith("assets/bgs/patch/") ||
      rel === "favicon.png" ||
      rel === "app.webmanifest" ||
      rel === "third-party-audio.txt" ||
      rel === "vorbis-worker-source.zip"
    ) {
      reachable.add(rel);
    }
  }

  // 2. Static code, CSS, and HTML references in src/ and index.html.
  const quotedPathRe =
    /["'`](?:\.?\/)?((?:assets|data|manual)\/[A-Za-z0-9_./%\u3000-\u9fff-]+\.[a-z0-9]{2,5}|favicon\.png|app\.webmanifest|third-party-audio\.txt|vorbis-worker-source\.zip)["'`]/gi;
  const codeFiles = [
    ...walkRelFiles(join(repoRoot, "src")).map((rel) => join(repoRoot, "src", rel)),
    join(repoRoot, "index.html"),
  ];
  for (const file of codeFiles) {
    if (!existsSync(file)) continue;
    const text = readFileSync(file, "utf8");
    for (const match of text.matchAll(quotedPathRe)) {
      const p = match[1];
      if (p.includes("${") || p.includes("..")) continue;
      add(p);
    }
  }

  // 3. Explicit dynamic UI textures (Title, readingStyle, calendar, weather, interludes, sample voice).
  for (const uiPath of [
    "assets/bgs/ic/T0000.png",
    "assets/bgs/root/T0000.png",
    "assets/bgs/root/T0010.png",
    "assets/bgs/root/T0020.png",
    "assets/bgs/root/T0101.png",
    "assets/bgs/root/T0201.png",
    "assets/bgs/root/sys_00000.png",
    "assets/bgs/root/sys_00001.png",
    "assets/bgs/root/sys_00010.png",
    "assets/bgs/root/sys_00011.png",
    "assets/bgs/root/sys_00200.png",
    "assets/bgs/root/sys_03000.png",
    "assets/bgs/root/sys_04010.png",
    "assets/bgs/patch/sys_01010.png",
    "assets/bgs/root/calender_00.png",
    "assets/bgs/root/calender_01.png",
    "assets/bgs/root/calender_10.png",
    "assets/bgs/root/calender_11.png",
  ]) {
    add(uiPath);
  }
  if (manifest.sound.sample) add(voiceUrl(manifest.sound.sample));

  for (const scope of ["ic", "root"]) {
    for (const kind of [0, 1, 3]) {
      for (const sheet of weatherSheets(kind)) add(bgUrl(manifest, scope, sheet));
    }
    for (const label of [0, 1, 100, 101, 102]) {
      for (const asset of interludeAssets(label)) add(bgUrl(manifest, scope, asset));
      add(soundUrl(manifest, scope, interludePlan(label).sound));
    }
  }

  // 4. Gallery landmarks, public opening movies, and Gallery music tracks.
  for (const [scope, ids] of [
    ["ic", ["b100101", "b100401"]],
    ["root", ["b101300", "b100700"]],
  ] as const) {
    for (const id of ids) add(bgUrl(manifest, scope, id));
  }
  add(movieUrl(manifest, 0));
  add(movieUrl(manifest, 10));
  for (const scope of ["ic", "root"]) {
    for (const trackId of Object.keys(manifest.sound.bgm[scope] ?? {})) {
      for (const url of musicUrls(manifest, scope, Number(trackId))) add(url);
    }
  }

  // 5. All 187 compiled scenarios: ops, visuals, audioBefore, interludes, masks, weather, overlays.
  const scenarioDir = join(publicDir, "data/scenario");
  const scenarioFiles = readdirSync(scenarioDir)
    .filter((f) => f.endsWith(".json"))
    .sort();

  for (const file of scenarioFiles) {
    const sceneId = file.slice(0, -5);
    const scope = assetScope(manifest, sceneId);
    const program = JSON.parse(readFileSync(join(scenarioDir, file), "utf8")) as {
      ops: Array<{ t?: string; id?: number; rec?: Record<string, unknown> }>;
      visuals?: Record<string, Array<Record<string, unknown>>>;
      audioBefore?: Record<string, Array<Record<string, unknown>>>;
      interludes?: Record<string, { label?: number }>;
    };

    const allOps: Array<{ t?: string; id?: number; rec?: Record<string, unknown> }> = [
      ...program.ops,
      ...Object.values(program.visuals ?? {})
        .flat()
        .map((rec) => ({ rec })),
      ...Object.values(program.audioBefore ?? {})
        .flat()
        .map((rec) => ({ rec })),
    ];

    for (const card of Object.values(program.interludes ?? {})) {
      if (typeof card.label === "number") {
        for (const name of interludeAssets(card.label)) add(bgUrl(manifest, scope, name));
        add(soundUrl(manifest, scope, interludePlan(card.label).sound));
      }
    }

    for (const op of allOps) {
      if (op.t === "movie" && typeof op.id === "number") {
        add(movieUrl(manifest, op.id * 10));
        continue;
      }
      const rec = op.rec;
      if (!rec) continue;
      const ev = String(rec.ev ?? "");
      if (ev === "img") {
        for (const list of [rec.stems, rec.alternateStems]) {
          if (!Array.isArray(list) || !list.length) continue;
          const resolved = list.map((s) => bgUrl(manifest, scope, String(s))).find(Boolean);
          add(resolved);
        }
        if (rec.transition !== undefined) {
          const mask = maskName(Number(rec.transition));
          if (mask) add(bgUrl(manifest, scope, mask));
        }
      } else if (ev === "spr" && typeof rec.file === "string") {
        add(spriteUrl(manifest, scope, rec.file.replace(/\.tga$/i, "")));
      } else if (ev === "overlay" && rec.action === "show" && typeof rec.name === "string") {
        add(bgUrl(manifest, scope, rec.name));
      } else if (ev === "weather") {
        for (const sheet of weatherSheets(Number(rec.kind ?? 3))) add(bgUrl(manifest, scope, sheet));
      } else if (ev === "cal") {
        for (const calUrl of calendarFiles(sceneId, true)) add(calUrl);
      } else if (ev === "bgm" && rec.track !== undefined) {
        for (const url of musicUrls(manifest, scope, Number(rec.track))) add(url);
      } else if ((ev === "se" || ev === "seCh") && rec.id !== undefined) {
        add(soundUrl(manifest, scope, Number(rec.id)));
      } else if (ev === "voice") {
        add(voiceUrl(rec.clip));
      }
    }
  }

  // 6. Legacy IC Gallery fallback art (ic/v*, ic_bak/b*) for imported wa2.gallery.v1 backups,
  // followed by Gallery CG thumbnails (tv*) for every reachable v* CG in the same archive.
  const legacyIcCounterparts: string[] = [];
  for (const rel of reachable) {
    const match = /^assets\/bgs\/(root|bak)\/([bv]\d+)\.png$/i.exec(rel);
    if (!match) continue;
    const name = match[2];
    const icArchive = name[0].toLowerCase() === "b" ? "ic_bak" : "ic";
    if (manifest.bgs[icArchive]?.includes(name)) {
      legacyIcCounterparts.push(`assets/bgs/${icArchive}/${name}.png`);
    }
  }
  for (const alt of legacyIcCounterparts) add(alt);

  const thumbnails: string[] = [];
  for (const rel of reachable) {
    const match = /^assets\/bgs\/(ic|root|ic_bak|bak)\/(v\d+)\.png$/i.exec(rel);
    if (!match) continue;
    const [, archive, name] = match;
    const thumb = `t${name}`;
    if (manifest.bgs[archive]?.includes(thumb)) {
      thumbnails.push(`assets/bgs/${archive}/${thumb}.png`);
    }
  }
  for (const thumb of thumbnails) add(thumb);

  // 7. Manual HTML local references (defensive in case of subpaths).
  const manualDir = join(publicDir, "manual");
  if (existsSync(manualDir)) {
    for (const file of readdirSync(manualDir).filter((f) => f.endsWith(".htm"))) {
      const html = readFileSync(join(manualDir, file), "utf8");
      for (const match of html.matchAll(/(?:src|href|background)\s*=\s*["']([^"'#?]+)["']/gi)) {
        const ref = match[1].trim();
        if (!ref || /^(?:https?:|mailto:|javascript:|data:|\/)/i.test(ref)) continue;
        add(normalize(join("manual", ref)).replace(/\\/g, "/"));
      }
    }
  }

  // 8. If drop480p is false, include all manifest movies; if true, keep only HD (*0) movies referenced above.
  if (options.drop480p === false) {
    for (const rel of Object.values(manifest.movies)) {
      if (rel) add(rel);
    }
  } else {
    // Also ensure every *0 HD movie registered in manifest.movies is kept if referenced or public.
    for (const [key, rel] of Object.entries(manifest.movies)) {
      if (rel && key.endsWith("0")) add(rel);
    }
  }

  const pruned = allPublicFiles.filter((rel) => !reachable.has(rel));
  return { reachable, allPublicFiles, pruned };
}
