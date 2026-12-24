/** Manifest lookup helpers: scope + file resolution for web assets. */
import { configurePlates } from "../video/imageCache.ts";
import { observeStartup } from "./network.ts";

export interface Manifest {
  entryPlates?:Record<string,string | [normal:string|null,reduced:string|null]>;
  losslessPlates?:string[];
  entryPreviews?:string[];
  savePreviews?:boolean;
  animations?: Record<string,import("../../core/overlays.ts").Animation>;
  integrity?: Record<string,string>;
  scripts: { root: string[] };
  icScenes: string[];
  movies: Record<string, string | null>;
  sprites: Record<string, string[]>;
  bgs: Record<string, string[]>;
  curves?: Record<string, number[]>;
  sound: {
    bgm: Record<string, Record<number, string[]>>;
    se: Record<string, Record<number, string>>;
    sample: string;
    voiceRoles?: Record<string,string>;
  };
}

let cached: Manifest | null = null;

// The same digest is required when playing a scene and validating a saved cursor.
export function fetchData(path:string, signal?:AbortSignal, m=cached, priority:RequestPriority="auto") {
  const integrity=m?.integrity?.[path.slice("data/".length)];
  if (m?.integrity && !integrity) throw new Error("Missing digest for "+path);
  return fetch(path,{signal,integrity,cache:"no-cache",priority});
}

export async function loadManifest(): Promise<Manifest> {
  if (cached) return cached;
  const controller=new AbortController();
  const timeout=setTimeout(()=>controller.abort(),15000);
  let data;
  try {
    const response=await fetch("data/manifest.json",{cache:"no-cache",signal:controller.signal});
    if (!response.ok) throw new Error();
    data=await response.json();
  } catch {
    throw new Error("资源清单加载失败，请检查网络后重试");
  } finally { clearTimeout(timeout); }
  if (!Array.isArray(data?.scripts?.root) || !Array.isArray(data?.icScenes) ||
      !data.bgs || !data.sprites || !data.sound || !data.movies)
    throw new Error("资源清单不完整，请重新加载");
  observeStartup();
  cached = data as Manifest;
  configurePlates(cached.losslessPlates,cached.entryPreviews);
  return cached;
}

export { getImage } from "../video/imageCache.ts";

// The client resolves names on a case-insensitive filesystem. Keep the real
// archive spelling in the URL so that the same assets work on Linux servers.
const fileIndexes = new WeakMap<string[], Map<string, string>>();
function lookup(names: string[] | undefined, name: string) {
  if (!names) return;
  let index = fileIndexes.get(names);
  if (!index) {
    index = new Map(names.map(file => [file.toLowerCase(), file]));
    fileIndexes.set(names, index);
  }
  return index.get(name.toLowerCase());
}

// Both clients search the root picture archive before IC, even in chapter
// 1001. The audio bank selector is separate.
export function spriteUrl(m: Manifest, _scope: string, name: string): string | null {
  for (const sc of ["root","ic"]) {
    const file = lookup(m.sprites[sc], name);
    if (file) return `assets/sprites/${sc}/${encodeURIComponent(file)}.png`;
  }
  return null;
}

export function bgUrl(m: Manifest, scope: string, name: string): string | null {
  // Old saves include gallery thumbnails as the first fallback. Never draw
  // one in place of a full-resolution background.
  if (/^tv\d+$/i.test(name)) return null;
  const order = /^b\d+$/i.test(name) ? ["bak","ic_bak"]
    : /^[vh]\d+$/i.test(name) ? ["patch","root","ic"]
    : ["patch", ...scopeOrder(m, scope)];
  for (const sc of order) {
    const file = lookup(m.bgs[sc], name);
    if (file) return `assets/bgs/${sc}/${encodeURIComponent(file)}.png`;
  }
  return null;
}

export function sceneryPreview(m:Manifest,scene:string,name:string) {
  if (!/^b\d+$/i.test(name)) return null;
  const original=bgUrl(m,assetScope(m,scene),name);
  if (!original) return null;
  return {original,url:m.savePreviews ?
    original.replace("assets/bgs/","assets/save-previews/").replace(/\.png$/,".webp") : original};
}

export function musicUrls(m: Manifest, scope: string, track: number): string[] {
  for (const sc of scopeOrder(m, scope)) {
    const names = m.sound.bgm[sc]?.[track];
    if (names) return names.map(name => `assets/audio/bgm/${sc}/${name}.ogg`);
  }
  return [];
}

export function soundUrl(m: Manifest, scope: string, id: number): string | null {
  for (const sc of scopeOrder(m, scope)) {
    const name = m.sound.se[sc]?.[id];
    if (name) return `assets/audio/se/${sc}/${name}.ogg`;
  }
  return null;
}

export function voiceUrl(clip: unknown): string | null {
  return typeof clip === "string" && /^(ic|root)\/v\d{5}$/.test(clip)
    ? `assets/audio/voice/${clip}.ogg` : null;
}

/** Chapter identity, used for audio, gallery progress and UI artwork. */
export function assetScope(m: Manifest, sceneId: string): string {
  return m.icScenes.includes(sceneId) ? "ic" : "root";
}

export function movieUrl(m: Manifest, id: number): string | null {
  const key = String(id).padStart(3, "0");
  const direct = m.movies[key];
  if (direct) return direct;
  const ic = m.movies["ic" + key];
  return ic ?? null;
}

function scopeOrder(m: Manifest, scope: string): string[] {
  return scope === "ic" ? ["ic", "root"] : ["root", "ic"];
}
