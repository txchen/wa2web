export interface Manifest {
  entryPlates?:Record<string,string | [normal:string|null,reduced:string|null]>;
  losslessPlates?:string[];
  entryPreviews?:string[];
  savePreviews?:boolean;
  animations?: Record<string,import("./overlays.ts").Animation>;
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

export function scopeOrder(m: Manifest, scope: string): string[] {
  return scope === "ic" ? ["ic", "root"] : ["root", "ic"];
}
