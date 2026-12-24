import {audio} from "../audio/audio.ts";
import {preloadImage,preparedImages} from "./imageCache.ts";
import {startupTransfer} from "../io/network.ts";
import {permitsPreload,permitsConstrainedPreload,postMovieSong,postMovieWipe} from "./lookahead.ts";
import type {Manifest} from "../io/manifest.ts";
import type {Runner} from "../../core/runner.ts";

// A single confirmed transition owns the requests. The video and
// its trailing WAIT hand off to the same production images and SE channels.
// No scene state, audio clock or canvas is advanced by preparing them.
export class MovieHandoff {
  private active?:{runner:Runner;idx:number;controller:AbortController};
  private openingMask=new WeakMap<Runner,number>();
  cancel() {
    this.active?.controller.abort();
    this.active=undefined;
  }
  // The opening WAIT has no video transfer on 3G. Leaving the wait
  // cancels both the delay and an unfinished image before playback.
  prepareOpening(manifest:Manifest,runner:Runner) {
    if (!permitsConstrainedPreload()) return;
    const plan=postMovieWipe(manifest,runner,true);
    if (!plan) return;
    this.cancel();
    const idx=runner.idx;
    const delay=450,wait=runner.events[idx-1];
    // f0000 is 191666 B as WebP or 232308 B as PNG. Leave 200 ms for
    // request setup and decode. A transfer that cannot fit would be
    // discarded at movie start, then downloaded again after buffering.
    if (wait?.t==="effect" && wait.rec.ev==="wait" && performance.getEntriesByType) {
      const sample=startupTransfer(performance.getEntriesByType("resource") as PerformanceResourceTiming[],location.origin);
      const bytes=manifest.losslessPlates?.includes(plan.pattern) ? 192000 : 233000;
      const budget=Number(wait.rec.frames)*1000/60-delay-200;
      if (sample && bytes*sample.ms>budget*sample.bytes) return;
    }
    const controller=new AbortController();
    const {signal}=controller;
    this.active={runner,idx,controller};
    const timer=setTimeout(async()=>{
      if (signal.aborted || runner.idx!==idx || !permitsConstrainedPreload()) return;
      preloadImage(plan.pattern,signal,"chapter");
      if (await preparedImages([plan.pattern],signal) && !signal.aborted)
        this.openingMask.set(runner,plan.idx);
    },delay);
    signal.addEventListener("abort",()=>clearTimeout(timer),{once:true});
  }
  async prepare(manifest:Manifest,runner:Runner,watching:boolean,remainingMs=0) {
    const fast=permitsPreload();
    if (!fast && !permitsConstrainedPreload()) return;
    const plan=postMovieWipe(manifest,runner,watching);
    if (!plan || this.active?.runner===runner && this.active.idx===plan.idx) return;
    this.cancel();
    const end=performance.now()+remainingMs;
    const {idx,pattern,plate,ambient,after,afterIdx}=plan;
    const controller=new AbortController();
    const {signal}=controller;
    this.active={runner,idx,controller};
    preloadImage(pattern,signal,"chapter");
    // The player can skip at any time. Finish the mask first: sharing
    // that request with ambient audio can stall the entire transition.
    const readyAtExit=!watching && this.openingMask.get(runner)===idx;
    if (readyAtExit) this.openingMask.delete(runner);
    if (!fast && !watching && !readyAtExit) return;
    if (fast) preloadImage(plate,signal,"chapter");
    if (!await preparedImages([pattern],signal) || signal.aborted || runner.idx>idx) return;
    if (!permitsPreload() && !((readyAtExit || watching && runner.idx<idx) && permitsConstrainedPreload())) return;
    if (!fast) preloadImage(plate,signal,"chapter");
    const sound=ambient && audio.preloadEffect(ambient,signal);
    if (!after) return;
    // The one-shot can be much larger than the entire opening shot.
    // Only use spare time after both the art and the loop have arrived.
    const [ready]=await Promise.all([preparedImages([plate],signal),sound]);
    if (!ready || signal.aborted || runner.idx>afterIdx ||
        !(permitsPreload() || watching && runner.idx<idx && permitsConstrainedPreload())) return;
    await audio.preloadEffect(after,signal);
    // A buffered film can leave tens of seconds idle. Finish the smaller
    // mask first. A skip while either SE is loading must not start another
    // large transfer during the following WAIT or on the first line.
    const idle=()=>watching && runner.idx===idx-2 && !signal.aborted &&
      (permitsPreload() || permitsConstrainedPreload());
    if (!idle()) return;
    const next=postMovieSong(manifest,runner);
    if (!next) return;
    preloadImage(next.pattern,signal,"chapter");
    if (!await preparedImages([next.pattern],signal) || !idle() || !audio.volumes.bgm) return;
    const start=performance.now();
    if (!await audio.preloadSong(next.song,signal) || !idle() || !next.following) return;
    // The next confirmed original is smaller than the introductory song.
    // Allow a full song transfer again plus two seconds for jitter. With
    // little time remaining, leave the regular stage preview in charge.
    const now=performance.now();
    if (end-now>Math.max(6000,now-start+2000))
      preloadImage(next.following,signal,"chapter");
  }
}
