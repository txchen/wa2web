import type { BnrRec } from "./types";

export const rainSheet="雨640x360";
export const rainTicks=120; // 30 atlas frames, four 60 Hz ticks apiece
const rain=[rainSheet], petals=["sakura1_2","sakura2","sakura3"], snow=["weather"];
export const weatherSheets=(kind:number):readonly string[]=>kind===0 ? rain : kind===1 ? petals : snow;

export interface Weather {
  kind:number;
  sx:number;
  sy:number;
  count:number;
  enabled:boolean;
  // Optional for save slots from before the original bit fields were decoded.
  persistent?:boolean;
  filled?:boolean;
  layer?:number;
  depth?:number;
  variant?:number;
  // Runtime progress at a saved stop, independent of the cue's initial
  // fill bit and current target. Older saves only record the live count.
  live?:number;
  rainTick?:number;
  flight?:string;
}

/** Direct entry to the original title (0x426322..0x426360). Both profiles
 * start 4/5 full, exclude the two near bands and sit behind the logo. */
export function titleSnow(dense:boolean):Weather {
  return {enabled:true,kind:3,sx:0,sy:dense ? 3 : 5,count:dense ? 400 : 200,
    layer:1,persistent:true,filled:true,variant:dense ? 0xe00 : 0x600};
}

/** A new SetWeather always replaces the emitter, even for the same kind.
 * ChangeWeather writes the targets in place, retaining particles in flight.
 * In both PC clients a field equal to -1000 leaves that target untouched. */
export function updateWeather(previous:Weather|null, r:BnrRec):Weather|null {
  if (!r.set && !previous?.enabled) return previous;
  const w = r.set ? {
    kind:Number(r.kind??3), sx:0, sy:10, count:128, enabled:true,
    filled:r.filled===true, layer:2, depth:Number(r.depth??0), persistent:false,
  } : previous!;
  const set = (key:string) => r[key]!=null && r[key]!==-1000;
  if (set("sx")) w.sx=Number(r.sx);
  if (set("sy")) w.sy=Number(r.sy);
  if (set("count")) w.count=Math.min(400,Math.max(0,Number(r.count)));
  if (set("layer")) w.layer=Number(r.layer);
  if (set("mode")) w.persistent=r.mode===1;
  // ChangeWeather writes a zero depth target, but the native updater
  // (40794b) only increments depth when below that target.
  return w;
}
