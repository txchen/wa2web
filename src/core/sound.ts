export type MusicPosition = { part: 0 | 1; seconds: number };
type Cue = { url:string; tail?:string; loop:boolean; vol:number; position?:MusicPosition };
export type SoundState = Partial<Record<string,Cue>>;

export function validSoundState(value:unknown): value is SoundState {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  return Object.entries(value).every(([key,c]) => {
    if (!c || typeof c !== "object" || typeof c.loop!=="boolean" ||
        typeof c.url!=="string" || !Number.isFinite(c.vol) || c.vol<0 || c.vol>1) return false;
    const music = /^assets\/audio\/bgm\/(ic|root)\/bgm\d{5}\.ogg$/;
    const p=c.position;
    if (p!==undefined && (!p || typeof p!=="object" ||
      Object.keys(p).some(k=>k!=="part" && k!=="seconds") ||
      !(p.part===0 || (key==="bgm" && p.part===1 && !!c.tail)) || !Number.isFinite(p.seconds) ||
      p.seconds<0 || p.seconds>86400)) return false;
    if (key==="bgm") return music.test(c.url) && (c.tail===undefined || (typeof c.tail==="string" && music.test(c.tail)));
    if (c.tail!==undefined || (key==="voice0" && !c.loop && p!==undefined)) return false;
    if (/^voice[0-2]$/.test(key)) return /^assets\/audio\/voice\/(ic|root)\/v\d{5}\.ogg$/.test(c.url);
    if (/^se[0-6]$/.test(key)) return /^assets\/audio\/se\/(ic|root)\/se\d{5}\.ogg$/.test(c.url);
    return false;
  });
}
