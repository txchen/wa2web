import type { BnrRec } from "../../core/types";
import { type Manifest } from "../io/manifest.ts";
import { audio, type RestorePlan, type SoundPart } from "./audio.ts";
import { concert, playEvents as applyEvents, validSoundState, type SoundState } from "../../core/sound.ts";
import type { SaveBlob } from "../../core/save.ts";
export type { SoundState } from "../../core/sound.ts";

export function captureSound(state:SoundState):SoundState {
  const copy=structuredClone(state);
  for (const [key,cue] of Object.entries(copy)) {
    // Replay the current spoken line in full. Keep ongoing ambience, backing
    // vocals and layered instrumental tracks aligned on their audio timeline.
    if (!cue || (key==="voice0" && !cue.loop)) continue;
    const position=audio.position(key,cue.url,cue.tail);
    if (position) cue.position=position;
    else if (!cue.loop) delete copy[key];
  }
  return copy;
}

export function refreshSavedMusic(blob:SaveBlob|null):SaveBlob|null {
  if (!blob?.sound) return blob;
  return {...blob,sound:captureSound(blob.sound)};
}

export function prepareRestore(state:SoundState|undefined,signal:AbortSignal) {
  if (!validSoundState(state)) return;
  const urls:string[]=[];
  // Match restore order. Only the main line and the current segment of
  // the song are useful immediately. Layered effects wait for commit.
  for (const [key,c] of Object.entries(state)) {
    if (!c?.vol) continue;
    if (key==="bgm" && audio.volumes.bgm) urls.push(c.position?.part===1 ? c.tail! : c.url);
    if (key==="voice0" && audio.volumes.voice) urls.push(c.url);
  }
  return audio.prepareRestore(urls,signal);
}

export function restoreSound(state?:SoundState,prepared?:RestorePlan) {
  return prepared ? prepared(()=>startSound(state)) : startSound(state);
}

function startSound(state?:SoundState) {
  audio.stopAll();
  if (!validSoundState(state)) return {};
  const effects:SoundPart[]=[];
  for (const [key,c] of Object.entries(state)) {
    if (!c) continue;
    if (key==="bgm") void audio.playBgm(c.url,0,c.tail,c.loop,c.vol,c.position);
    else if (key.startsWith("voice")) void audio.playVoice(c.url,Number(key.slice(5)),c.loop,c.vol,c.position);
    else effects.push({url:c.url,ch:Number(key.slice(2)),loop:c.loop,vol:c.vol,fadeMs:0,offset:c.position});
  }
  if (effects.length) {
    const song=effects.find(p=>p.ch===2 && !p.loop && concert(p.url));
    if (song) song.concert=true;
    void audio.playTogether(effects);
  }
  return structuredClone(state);
}

export function playEvents(m:Manifest,scope:string,state:SoundState,events:BnrRec[],skip:boolean) {
  applyEvents(m,scope,state,events,skip,audio);
}
