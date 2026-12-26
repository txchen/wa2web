import type { Runner } from "./runner.ts";

export type TextRun = {start:number; end:number; ruby?:string; size?:number};
export type Beat = {at:number; frames:number};

/** Keep word positions in the plain-text string used by history and assistive technology. */
export function dialogue(source:string, preserveIndent=false) {
  const runs:TextRun[]=[];
  const beats:Beat[]=[];
  let size:number|undefined;
  let text="";
  const append=(part:string,ruby?:string)=>{
    const start=text.length;
    text+=part;
    if ((size || ruby) && part) runs.push({start,end:text.length,size,ruby});
  };
  const safe=source.replace(/[\u0000-\u0009\u000B-\u001F\u007F]/g,"");
  const raw=preserveIndent ? safe.replace(/^\n+/,"").trimEnd() : safe.trim();
  const tags=/<R([^>|]+)\|([^>]*)>|<[Ww](\d+)>|<([FS])(\d+)|[<>]|\\k/g;
  let offset=0;
  for (const match of raw.matchAll(tags)) {
    append(raw.slice(offset,match.index));
    offset=match.index!+match[0].length;
    if (match[1]) append(match[1]+"（"+match[2]+"）",match[2]);
    else if (match[3]) beats.push({at:text.length,frames:Number(match[3])});
    else if (match[4]==="F") size=Number(match[5]);
    else if (match[0]===">") size=undefined;
  }
  append(raw.slice(offset));
  return {text,runs,beats};
}

export function cleanText(s:string):string {
  return dialogue(s).text.trim();
}

/** A wait consumes elapsed time once. A user reveal bypasses the remaining waits. */
export class RevealClock {
  private next=0;
  private remaining=0;
  private beats:(Beat & {skipTo?:number})[];
  constructor(beats:Beat[], runs:TextRun[]=[], start=0) {
    // History and bookmarks include （reading）. It takes no extra reveal time.
    const skips=runs.filter(r=>r.ruby && r.start>=start).map(r=>({
      at:r.end-r.ruby!.length-2,frames:0,skipTo:r.end,
    }));
    this.beats=skips.length ? [...beats,...skips].sort((a,b)=>a.at-b.at) : beats;
  }
  get paused(){ return this.remaining>0 || this.next<this.beats.length; }
  tick(pos:number,seconds:number,speed:number) {
    while (seconds>0) {
      if (this.remaining>0) {
        const used=Math.min(this.remaining,seconds);
        this.remaining-=used;
        seconds-=used;
        continue;
      }
      const beat=this.beats[this.next];
      if (!beat || pos+seconds*speed<beat.at) return pos+seconds*speed;
      seconds-=Math.max(0,beat.at-pos)/speed;
      pos=beat.skipTo??beat.at;
      this.remaining=beat.frames/60;
      this.next++;
    }
    return pos;
  }
}

/** One LSCR page can span multiple commands and multiple inline click stops.
 * Keep visible context separate from the new text used by history and speech.
 */
export function passage(runner:Runner) {
  const op=runner.events[runner.idx];
  if (op?.t!=="line") throw new Error("Not on a line");
  const page=runner.pages?.[runner.idx];
  const source=runner.tokens[op.token];
  const parts=page?.novel ? source.split("\\k") : [source];
  if (parts.length>1 && !parts[parts.length-1].trim()) parts.pop();
  runner.paragraphs=parts.length;
  runner.paragraph=Math.min(runner.paragraph,parts.length-1);
  const before=page?.before.map(token=>runner.tokens[token]).join("")??"";
  const prior=before+parts.slice(0,runner.paragraph).join("");
  const current=parts[runner.paragraph];
  const parsed=dialogue(prior+current,page?.novel);
  const excerpt=cleanText(current);
  const start=Math.max(0,parsed.text.length-excerpt.length);
  const beats=parsed.beats.filter(b=>b.at>=start);
  return {text:parsed.text,runs:parsed.runs,beats,start,excerpt,novel:!!page?.novel};
}

export function finishPassage(runner:Runner,timed=false) {
  if (runner.events[runner.idx]?.t!=="line") return;
  if (timed && runner.pacing==="hold" && runner.paragraph+1===runner.paragraphs) {
    runner.afterLine();
    runner.idx++; // The timed caption already consumed the adjacent WAIT.
  }
  else if (runner.paragraphs>1) runner.afterParagraph();
  else runner.afterLine();
}
