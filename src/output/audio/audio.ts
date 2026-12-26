import type { MusicPosition, SoundPart } from "../../core/sound.ts";
import { decodeClip } from "./codec.ts";
import { permitsPreload } from "../video/lookahead.ts";
import { voiceDuration, VoiceIntegrityError, voiceFailure } from "../../core/voiceDelivery.ts";
import { beginLoad } from "../io/loadStatus.ts";
import { voiceIndex } from "./voiceIndex.ts";
import type { VoiceMix } from "../../core/voiceMix.ts";

/** A channel owns its scheduled sources, including any pending decode. */
type Bus = "voice" | "se" | "bgm";
export type ReplayResult = "ended" | "cancelled" | "failed";
type Clock = { started: number; lengths: number[] };
export type { SoundPart } from "../../core/sound.ts";
type Concert={anchor?:number};
type Prepared={url:string;abort:AbortController;data:Promise<AudioBuffer|null>};
type PendingAudio={abort:AbortController;data:Promise<ArrayBuffer|null>};
export type RestorePlan=<T>(start:()=>T)=>T;
type SyncPoint=()=>Promise<number>;
type StartOptions={
  tail?:string;
  offset?:MusicPosition;
  complete?:(result:ReplayResult)=>void;
  sync?:SyncPoint;
  concert?:Concert;
  prepared?:Prepared;
};
interface Playing {
  url: string;
  volume:number;
  sources: AudioBufferSourceNode[];
  gain: GainNode;
  loop: boolean;
  abort: AbortController;
  tail?: string;
  offset: MusicPosition;
  clock?: Clock;
  complete?: (result:ReplayResult)=>void;
  pendingLevel?: {vol:number;ms:number};
  synchronizing?:boolean;
  concert?:Concert;
  awaitingTail?:boolean;
}

// Positions are relative to the actual decoded part, not the containing song.
// AudioContext.currentTime freezes on suspend, unlike performance.now().
export function musicPosition(start: MusicPosition, lengths: number[], loop: boolean, elapsed: number): MusicPosition {
  let part = start.part;
  let seconds = start.seconds + Math.max(0, elapsed);
  if (!part && lengths.length===2 && seconds>=lengths[0]) {
    part=1;
    seconds-=lengths[0];
  }
  const duration=lengths[part];
  if (!(duration>0)) return {part,seconds:0};
  return {part,seconds:loop && seconds>=duration ? seconds%duration : Math.min(seconds,duration)};
}
function contextType() {
  return window.AudioContext ?? (window as unknown as {webkitAudioContext?:typeof AudioContext}).webkitAudioContext;
}

function ramp(gain: AudioParam, value: number, ms: number, now: number) {
  gain.cancelScheduledValues(now);
  gain.setValueAtTime(gain.value, now);
  if (ms > 0) gain.linearRampToValueAtTime(value, now + ms/1000);
  else gain.setValueAtTime(value, now);
}

type VoiceProgress=(done:number,total:number)=>void;

async function fetchBytes(url:string,signal:AbortSignal,low=false,progress?:VoiceProgress) {
  signal.throwIfAborted();
  const response=await fetch(url,{signal,priority:low?"low":"auto"});
  if (!response.ok || response.headers.get("Content-Type")?.includes("text/html"))
    throw Object.assign(new Error("音频加载失败 "+response.status),{status:response.status});
  // Some hosts omit the length or send an encoded representation. Show
  // indeterminate progress for those rather than invent a percentage.
  const size=Number(response.headers.get("Content-Length"));
  if (!progress || !response.body || response.headers.has("Content-Encoding") ||
      !Number.isSafeInteger(size) || size<=0 || size>8*1024*1024) return response.arrayBuffer();
  const stream=response.body.getReader(),data=new Uint8Array(size);
  let used=0;
  try {
    while (true) {
      const {value,done}=await stream.read();
      signal.throwIfAborted();
      if (done) break;
      if (used+value.length>size) throw new VoiceIntegrityError();
      data.set(value,used);
      used+=value.length;
      progress(used,size);
    }
    if (used!==size) throw new VoiceIntegrityError();
    return data.buffer;
  } finally { stream.releaseLock(); }
}

const pcmBytes = (buffer: AudioBuffer) => buffer.length * buffer.numberOfChannels * 4;

class PcmCache {
  private entries = new Map<string, AudioBuffer>();
  private limit: number;
  bytes = 0;

  constructor(mib: number) { this.limit = mib * 1024 * 1024; }
  has(url: string) { return this.entries.has(url); }
  get(url: string) {
    const hit = this.entries.get(url);
    if (hit) {
      this.entries.delete(url);
      this.entries.set(url, hit);
    }
    return hit;
  }
  add(url: string, buffer: AudioBuffer) {
    const size = pcmBytes(buffer);
    if (size > this.limit || this.has(url)) return;
    for (const [key, oldest] of this.entries) {
      if (this.bytes + size <= this.limit) break;
      this.entries.delete(key);
      this.bytes -= pcmBytes(oldest);
    }
    this.entries.set(url, buffer);
    this.bytes += size;
  }
}

export class AudioManager {
  private retryAudio=new Set<string>();
  private restoring?:Map<string,PendingAudio>;
  private effectHints=new Map<string,PendingAudio & {detach:()=>void;cancel:()=>void}>();
  private songHint?:{url:string;cancel:()=>void;bytes?:ArrayBuffer};
  // The movie may finish long before the first music cue. Hold one
  // complete, compressed intro through the following lines. Never start
  // playback or allocate decoded PCM during the movie.
  async preloadSong(url:string,signal:AbortSignal) {
    if (signal.aborted || !this.volumes.bgm || typeof window==="undefined" || !this.supported ||
        this.retryAudio.has(url) || this.channels.has("bgm") ||
        !/^assets\/audio\/bgm\/(?:ic|root)\/bgm\d{5}\.ogg$/.test(url)) return false;
    if (this.pool(url).has(url)) return true;
    if (this.songHint?.url===url) return !!this.songHint.bytes;
    this.cancelSongPreload();
    const controller=new AbortController();
    const cancel=()=>{
      clearTimeout(timer);
      controller.abort();
      if (this.songHint?.cancel===cancel) this.songHint=undefined;
    };
    this.songHint={url,cancel};
    let timer=setTimeout(cancel,30000);
    signal.addEventListener("abort",cancel,{once:true});
    try {
      const bytes=await fetchBytes(url,controller.signal,true);
      if (this.songHint?.cancel!==cancel) return false;
      this.songHint.bytes=bytes;
      clearTimeout(timer);
      timer=setTimeout(cancel,90000);
      return true;
    } catch { cancel(); return false; }
    finally { signal.removeEventListener("abort",cancel); }
  }
  cancelSongPreload() { this.songHint?.cancel(); }

  // Only the caller knows when the movie has enough buffered data to
  // spare the link. Keep compressed bytes until a real sound cue arrives.
  async preloadEffect(url:string,signal:AbortSignal):Promise<void> {
    if (signal.aborted || !this.volumes.se || typeof window==="undefined" || !this.supported ||
        !/^assets\/audio\/se\/(?:ic|root)\/se\d{5}\.ogg$/.test(url)) return;
    const existing=this.effectHints.get(url);
    if (existing) { await existing.data; return; }
    if (this.effectHints.size>=2 || this.pool(url).has(url) || this.retryAudio.has(url)) return;
    for (const playing of this.channels.values())
      if (playing.url===url) return;
    for (const prepared of this.prepared.values())
      if (prepared.url===url) return;

    const abort=new AbortController();
    const detach=()=>{
      clearTimeout(timer);
      signal.removeEventListener("abort",cancel);
      if (this.effectHints.get(url)?.abort===abort) this.effectHints.delete(url);
    };
    const cancel=()=>{detach();abort.abort();};
    const timer=setTimeout(cancel,30000);
    signal.addEventListener("abort",cancel,{once:true});
    const data=fetchBytes(url,abort.signal,true).catch(()=>null);
    this.effectHints.set(url,{abort,data,detach,cancel});
    const bytes=await data;
    clearTimeout(timer);
    if (!bytes) detach();
  }

  cancelEffectPreloads() {
    for (const task of this.effectHints.values()) task.cancel();
  }

  // A save already identifies the exact clips. Fetch only their compressed
  // bytes while validating the scene. The playing scene keeps its own audio.
  prepareRestore(urls:string[],signal:AbortSignal):RestorePlan|undefined {
    if (!urls.length || signal.aborted || typeof window==="undefined" || !this.supported || !permitsPreload() ||
        (navigator as Navigator & {connection?:{type?:string}}).connection?.type==="cellular") return;
    const pending=new Map<string,PendingAudio>();
    const discard=()=>{
      for (const task of pending.values()) task.abort.abort();
      pending.clear();
    };
    signal.addEventListener("abort",discard,{once:true});
    for (const url of urls.slice(0,2)) {
      if (this.pool(url).has(url) || this.retryAudio.has(url) || pending.has(url)) continue;
      if (url.startsWith("assets/audio/voice/") && this.mix[this.performer(url)]===0) continue;
      const abort=new AbortController();
      const data=fetchBytes(url,abort.signal,true).catch(()=>null);
      pending.set(url,{abort,data});
    }
    return start=>{
      if (signal.aborted) return start();
      signal.removeEventListener("abort",discard);
      // Only synchronous channel starts from this particular restore may
      // claim these transfers. Never publish them to unrelated playback.
      this.restoring=pending;
      try { return start(); }
      finally { this.restoring=undefined; discard(); }
    };
  }
  private ctx: AudioContext | null = null;
  private buses!: Record<Bus, GainNode>;
  private musicEffects = new PcmCache(32);
  private voices = new PcmCache(12);
  private pool(url:string) {
    return url.startsWith("assets/audio/voice/") ? this.voices : this.musicEffects;
  }
  private channels = new Map<string, Playing>();
  private prepared = new Map<number,Prepared>();
  private mix:VoiceMix={};
  private roles?:Record<string,string>;
  private performer=voiceIndex();
  private speakers=new Map<number,GainNode>();
  private fading = new Set<Playing>();
  private effectId = 0;
  private duck = false;
  volumes = { bgm: 0.8, se: 0.9, voice: 0.9 };
  lastVoice: string | null = null;
  lastSe: string | null = null;
  voicePlays = 0;
  sePlays = 0;

  state() {
    const active = [...this.channels].map(([key,c]) => ({key, url:c.url, scheduled:c.sources.length, loop:c.loop,
      level:c.gain.gain.value,role:key.startsWith("voice") ? this.performer(c.url) : undefined,
      mix:key.startsWith("voice") ? this.speakers.get(this.performer(c.url))?.gain.value : undefined}));
    return {ctx:this.ctx?.state ?? null, bgm:this.channels.get("bgm")?.url ?? null, active, cacheBytes:this.musicEffects.bytes+this.voices.bytes, voiceCacheBytes:this.voices.bytes};
  }

  bgmClock() {
    const clip=this.channels.get("bgm");
    if (!clip) return;
    const position=this.bgmPosition(clip.url,clip.tail);
    if (!position) return;
    const lengths=clip.clock?.lengths;
    return {position, duration:lengths?.[position.part] || 0};
  }

  bgmPosition(url:string,tail?:string):MusicPosition | undefined {
    return this.position("bgm",url,tail);
  }

  position(key:string,url:string,tail?:string):MusicPosition | undefined {
    const clip=this.channels.get(key);
    if (!clip || clip.url!==url || clip.tail!==tail || !this.ctx) return;
    if (!clip.clock) return this.pendingPosition(clip,this.ctx.currentTime);
    // A stalled connection can outlast the intro. Do not count a gap
    // as music the listener heard when saving the cursor.
    if (clip.awaitingTail) {
      const played=this.ctx.currentTime-clip.clock.started+clip.offset.seconds-clip.clock.lengths[0];
      if (played>=0) return {part:1,seconds:0};
    }
    return musicPosition(clip.offset,clip.clock.lengths,clip.loop,this.ctx.currentTime-clip.clock.started);
  }

  private pendingPosition(clip:Playing,now:number) {
    const anchor=clip.concert?.anchor;
    return {...clip.offset,seconds:clip.offset.seconds+(anchor===undefined?0:Math.max(0,now-anchor))};
  }

  get waitingForConcert() {
    if (!this.volumes.se || this.ctx?.state!=="running") return false;
    for (const clip of this.channels.values()) if (clip.concert && clip.concert.anchor===undefined) return true;
    return false;
  }
  get waitingForEnsemble() {
    for (const clip of this.channels.values()) if (clip.synchronizing && !clip.concert) return true;
    return this.waitingForConcert;
  }

  ensure(replacing?:string):AudioContext|null {
    if (this.ctx && this.ctx.state!=="closed") return this.ctx;
    const AC=contextType();
    if (!AC) return null;
    let ctx:AudioContext;
    try { ctx=new AC(); } catch { return null; }
    if (ctx.state==="closed") return null;
    // A closed graph cannot be resumed. Retain decoded PCM, but all gain
    // nodes and sources are bound to the old context. Never resurrect a
    // finished one-shot effect or a history queue after a device change.
    const restart:Array<()=>void>=[];
    if (this.ctx) {
      const {lastVoice,lastSe}=this;
      for (const [key,clip] of this.channels) {
        if (key===replacing || clip.complete || (!clip.loop && key!=="voice0" && key!=="bgm")) continue;
        const bus=key==="bgm" ? "bgm" : key.startsWith("voice") ? "voice" : "se";
        const offset=this.position(key,clip.url,clip.tail);
        restart.push(()=>{void this.start(bus,key,clip.url,clip.loop,clip.volume,0,{offset,tail:clip.tail});});
      }
      // A pointer-up unlock may run before the retry button's click.
      // A failed line with no node still owns that action across the
      // device change. A new line, on the other hand, replaces it.
      this.resetGraph(replacing!=="voice0" && !this.channels.has("voice0"));
      this.lastVoice=lastVoice;
      this.lastSe=lastSe;
      this.speakers.clear();
    }
    this.ctx=ctx;
    ctx.addEventListener?.("statechange",()=>{
      if (ctx!==this.ctx) return;
      // The platform can return audio focus without a visibility event.
      if (ctx.state!=="running") this.discardFades();
      else if (this.paused) this.suspend();
    });
    this.buses = {bgm:ctx.createGain(), voice:ctx.createGain(), se:ctx.createGain()};
    Object.values(this.buses).forEach(g => g.connect(ctx.destination));
    this.applyVolumes();
    if (this.paused || (typeof document!=="undefined" && document.hidden)) this.suspend();
    for (const start of restart) start();
    return ctx;
  }

  get supported() {
    return !!this.ctx || typeof window.AudioContext==="function" || "webkitAudioContext" in window;
  }

  configureVoices(roles:Record<string,string>|undefined, mix:VoiceMix) {
    if (roles!==this.roles) {
      this.performer=voiceIndex(roles);
      this.roles=roles;
    }
    this.mix=mix;
    if (this.ctx) for (const [id,node] of this.speakers)
      ramp(node.gain,mix[id]??1,20,this.ctx.currentTime);
  }

  private speakerBus(url:string) {
    const id=this.performer(url);
    let gain=this.speakers.get(id);
    if (!gain) {
      gain=this.ctx!.createGain();
      gain.gain.value=this.mix[id]??1;
      gain.connect(this.buses.voice);
      this.speakers.set(id,gain);
    }
    return gain;
  }

  applyVolumes() {
    if (!this.volumes.se) this.cancelEffectPreloads();
    if (!this.volumes.bgm) this.cancelSongPreload();
    if (!this.ctx) return;
    for (const bus of ["voice","se","bgm"] as const)
      ramp(this.buses[bus].gain,this.volumes[bus] * (bus === "bgm" && this.duck ? .3 : 1),0,this.ctx.currentTime);
  }

  private async decode(url:string,signal:AbortSignal,voice?:VoiceProgress):Promise<AudioBuffer> {
    const source=this.retryAudio.has(url) ? url+"?wa2-retry="+Date.now() : url;
    const reload=()=>fetchBytes(source,signal);
    const decode=async(raw:ArrayBuffer)=>{
      // Prepared voices, replay and parallel channels share the PCM cache
      // with dialogue even when they have no progress indicator.
      if (!url.startsWith("assets/audio/voice/")) return decodeClip(this.ctx!,raw,signal,undefined,reload);
      const duration=voiceDuration(raw);
      if (!duration) throw new VoiceIntegrityError("Invalid Ogg voice");
      try { return await decodeClip(this.ctx!,raw,signal,duration,async()=>{
        const bytes=await reload();
        if (voiceDuration(bytes)!==duration) throw new VoiceIntegrityError();
        return bytes;
      }); }
      catch {
        signal.throwIfAborted();
        throw new DOMException("Cannot decode voice","EncodingError");
      }
    };
    // Network errors and user cancellation do not imply bad cached bytes.
    const effect=this.effectHints.get(url);
    const ready=effect ?? this.restoring?.get(url);
    let data:ArrayBuffer|null=null;
    if (ready) {
      // Transfer cancellation to the playing channel before the first await.
      if (effect) effect.detach();
      else this.restoring!.delete(url);
      const cancel=()=>ready.abort.abort();
      signal.addEventListener("abort",cancel,{once:true});
      try { data=await ready.data; }
      finally { signal.removeEventListener("abort",cancel); }
      signal.throwIfAborted();
    }
    let hinted=!!effect && data!==null;
    if (this.songHint?.url===url) {
      if (!data && this.songHint.bytes) {
        data=this.songHint.bytes;
        hinted=true;
      }
      this.cancelSongPreload();
    }
    data??=await fetchBytes(source,signal,false,voice);
    signal.throwIfAborted();
    try {
      const buf=await decode(data);
      this.retryAudio.delete(url);
      return buf;
    } catch(error) {
      if (!signal.aborted) this.retryAudio.add(url);
      // A corrupt speculative payload gets one normal repair attempt.
      if (hinted && !signal.aborted) return this.decode(url,signal);
      throw error;
    }
  }

  private async buffer(url:string,signal:AbortSignal,voice?:VoiceProgress) {
    const cached = this.pool(url).get(url);
    if (cached) return cached;
    let buf:AudioBuffer;
    try { buf=await this.decode(url,signal,voice); }
    catch (error) {
      // One repair for the same request, before any source is scheduled.
      // A replacement line owns its own signal and never inherits this retry.
      if (!voice || signal.aborted || globalThis.navigator?.onLine===false ||
          voiceFailure(error, globalThis.navigator?.onLine)==="timeout" || (error as {status?:number}|null)?.status===429) throw error;
      // A corrupt response may already have reached the last byte.
      // Don't leave a stale 100% indicator while the replacement starts.
      voice(0,1);
      this.retryAudio.add(url);
      buf=await this.decode(url,signal,voice);
    }
    signal.throwIfAborted();
    this.pool(url).add(url,buf);
    return buf;
  }

  private audioUnavailableShown=false;
  private voiceLoad?:ReturnType<typeof beginLoad>;
  private unwatchVoice?:()=>void;
  private clearVoiceLoad() {
    this.unwatchVoice?.();
    this.unwatchVoice=undefined;
    this.voiceLoad?.finish();
    this.voiceLoad=undefined;
  }
  private watchVoice(ctx:AudioContext,clip:Playing) {
    // start() can succeed while the context is suspended by autoplay
    // policy. Keep the single queued source. A gesture should resume it
    // rather than schedule a duplicate or fetch the same clip again.
    if (typeof document==="undefined" || !ctx.addEventListener) return;
    let timer:ReturnType<typeof setTimeout>;
    let recover:ReturnType<typeof setTimeout>|undefined;
    let wasRunning=false,recoveryTried=false;
    const notify=()=>{
      if (this.channels.get("voice0")!==clip || document.hidden || this.paused || ctx.state==="running") return;
      // History has its own failure state. A queued replay cannot finish
      // while the audio clock is stopped.
      if (clip.complete) {
        this.stop("voice0",0,"failed");
        return;
      }
      this.voiceLoad?.finish();
      const load=this.voiceLoad=beginLoad("voice",clip.url);
      load.fail("blocked",()=>{
        if (this.voiceLoad!==load || this.channels.get("voice0")!==clip) return;
        this.resume();
        timer=setTimeout(notify,800);
      });
    };
    const changed=()=>{
      clearTimeout(timer);
      // Keep listening after the first audible frame. The OS can take
      // audio focus away in the middle of an otherwise healthy line.
      if (ctx.state==="running" || document.hidden || this.paused) {
        clearTimeout(recover);
        wasRunning=ctx.state==="running" && !document.hidden && !this.paused;
        this.voiceLoad?.finish();
        this.voiceLoad=undefined;
      } else {
        // An audio route can change under a visible page. Give the device
        // a moment to settle, then try once on the same graph. Never wake
        // a hidden page, bypass initial autoplay or retry in a loop.
        if (wasRunning && !recoveryTried && !clip.complete && ctx.state!=="closed") {
          wasRunning=false;
          recover=setTimeout(()=>{
            if (this.channels.get("voice0")===clip && !this.paused && !document.hidden &&
                ctx.state!=="closed" && ctx.state!=="running") {
              recoveryTried=true;
              this.resume();
            }
          },150);
        }
        timer=setTimeout(notify,800);
      }
    };
    ctx.addEventListener("statechange",changed);
    document.addEventListener("visibilitychange",changed);
    window.addEventListener("pageshow",changed);
    this.unwatchVoice=()=>{
      clearTimeout(timer);
      clearTimeout(recover);
      ctx.removeEventListener("statechange",changed);
      document.removeEventListener("visibilitychange",changed);
      window.removeEventListener("pageshow",changed);
    };
    changed();
  }
  leaveVoiceLine() {
    this.clearVoiceLoad();
    // A line already audible may run into the next silent line. Don't
    // start its speech for the first time after the player has advanced.
    const clip=this.channels.get("voice0");
    if (clip && !clip.loop && !clip.complete && (!clip.sources.length || this.ctx?.state!=="running"))
      this.stop("voice0");
  }

  private discard(clip:Playing) {
    for (const src of clip.sources) {
      src.onended=null;
      src.disconnect();
      if (this.ctx?.state!=="closed") src.stop();
    }
    clip.sources=[];
    clip.gain.disconnect();
  }

  private discardFades() {
    for (const clip of this.fading) this.discard(clip);
    this.fading.clear();
  }

  stop(key: string, fadeMs = 0, result:ReplayResult="cancelled") {
    const clip = this.channels.get(key);
    if (key==="voice0" && (result!=="failed" || clip?.complete)) this.clearVoiceLoad();
    if (!clip || !this.ctx) return;
    this.channels.delete(key);
    clip.complete?.(result);
    clip.abort.abort();
    clip.awaitingTail=false;
    if (!clip.sources.length || this.ctx.state!=="running") {
      // Suspended clocks never reach a scheduled fade deadline. Sever
      // the graph immediately so unlocking cannot play a stack of tails.
      this.discard(clip);
      return;
    }
    const now = this.ctx.currentTime;
    ramp(clip.gain.gain,0,fadeMs,now);
    this.fading.add(clip);
    for (const src of clip.sources) src.stop(now+fadeMs/1000);
  }

  stopAll() {
    this.resetGraph(false);
  }

  private resetGraph(keepRetry:boolean) {
    if (!keepRetry) this.clearVoiceLoad();
    this.cancelSongPreload();
    this.cancelEffectPreloads();
    for (const part of this.prepared.values()) part.abort.abort();
    this.prepared.clear();
    for (const key of this.channels.keys()) this.stop(key);
    this.discardFades();
    this.lastVoice = this.lastSe = null;
  }

  private source(key:string,clip:Playing,buffer:AudioBuffer,loop:boolean) {
    const src=this.ctx!.createBufferSource();
    src.buffer=buffer;
    src.loop=loop;
    src.connect(clip.gain);
    clip.sources.push(src);
    src.onended=()=>{
      src.disconnect();
      clip.sources=clip.sources.filter(s=>s!==src);
      if (clip.sources.length || clip.awaitingTail) return;
      clip.gain.disconnect();
      this.fading.delete(clip);
      if (this.channels.get(key)===clip) {
        if (key==="voice0") this.clearVoiceLoad();
        this.channels.delete(key);
        clip.complete?.("ended");
      }
    };
    return src;
  }

  private async start(bus:Bus,key:string,url:string,loop:boolean,vol:number,fadeMs:number,options:StartOptions={}) {
    const {tail,offset={part:0,seconds:0},complete,sync,prepared}=options;
    const dialogue=key==="voice0" && !loop && !complete && vol && this.volumes.voice &&
      this.mix[this.performer(url)]!==0;
    const ctx = this.ensure(key);
    if (!ctx) {
      // Even if the replacement device is unavailable, this command
      // supersedes the old channel. Don't resurrect it on the next unlock.
      this.stop(key);
      // Some embedded browsers have no Web Audio. Distinguish that from
      // a temporary refusal to create a context, and never fetch a clip
      // we cannot play. A permanent limitation needs only one notice.
      if (dialogue) {
        if (contextType()) {
          const load=this.voiceLoad=beginLoad("voice",url);
          load.fail("blocked",()=>{
            if (this.voiceLoad===load) void this.playVoice(url,0,false,vol,offset);
          });
        } else if (!this.audioUnavailableShown) {
          this.audioUnavailableShown=true;
          this.voiceLoad=beginLoad("voice",url);
          this.voiceLoad.fail("unsupported");
        }
      }
      complete?.("failed");
      void sync?.();
      return;
    }
    this.stop(key, bus==="voice" ? 12 : bus==="bgm" ? Math.min(400,fadeMs) : 0);
    const gain = ctx.createGain();
    gain.connect(bus==="voice" ? this.speakerBus(url) : this.buses[bus]);
    const clip:Playing = {url,volume:vol,gain,loop,abort:prepared?.abort??new AbortController(),sources:[],tail,offset,complete};
    this.channels.set(key,clip);
    const load=dialogue ? beginLoad("voice",url) : undefined;
    if (load) this.voiceLoad=load;
    const failVoice=(error:unknown)=>{
      if (!load || this.voiceLoad!==load) return;
      load.fail(voiceFailure(error, globalThis.navigator?.onLine),()=>{
        if (this.voiceLoad===load && !this.channels.has(key))
          void this.playVoice(url,0,false,vol,offset);
      });
    };
    if (sync) {
      clip.synchronizing=true;
      clip.concert=options.concert;
      clip.abort.signal.addEventListener("abort",()=>{ void sync(); },{once:true});
    }
    // An unanswered request must not block an LSCR sound wait indefinitely.
    const expire = () => {
      if (this.channels.get(key)!==clip) return;
      failVoice(new DOMException("Voice timed out","TimeoutError"));
      if (clip.awaitingTail && clip.sources.length) clip.abort.abort();
      else this.stop(key,0,"failed");
    };
    let deadline=setTimeout(expire,30000);
    try {
      const beginLevel=(when:number)=>{
        gain.gain.value=clip.pendingLevel ? vol : 0;
        ramp(gain.gain,clip.pendingLevel?.vol??vol,clip.pendingLevel?.ms??fadeMs,when);
      };
      const readCurrent=(source:string)=>this.buffer(source,clip.abort.signal,load?.progress);
      // A save inside B can resume immediately without downloading the intro.
      const first=prepared ? await prepared.data : offset.part===0 ? await readCurrent(url) : null;
      const buffers=[first];
      if (tail) {
        // Give the intro the entire link first. Only hold a short remaining
        // fragment for a joint start (e.g. restoring right at the join).
        clip.awaitingTail=!!first && first.duration-offset.seconds>=2;
        buffers.push(offset.part===1 ? await readCurrent(tail) :
          clip.awaitingTail ? null : await this.buffer(tail,clip.abort.signal));
      }
      if (prepared && !buffers[0]) throw new Error("Prepared sound unavailable");
      let when=sync ? await sync() : ctx.currentTime;
      clip.synchronizing=false;
      if (this.channels.get(key)!==clip) return;
      if (clip.concert && when<ctx.currentTime) {
        // The performance clock was released while this channel was still
        // downloading. Start on the current beat, including any saved seek.
        when=ctx.currentTime;
        clip.offset=this.pendingPosition(clip,when);
      }
      // The spoken line's clock is used for preloading only. captureSound
      // still omits the main voice offset so a load replays the whole line.
      if (bus==="bgm" || key.startsWith("se") || bus==="voice") {
        const lengths=buffers.map(buf=>buf?.duration ?? 0);
        clip.offset=musicPosition(clip.offset,lengths,loop,0);
        clip.clock={started:when,lengths};
        if (!loop && clip.offset.seconds>=lengths[clip.offset.part]) {
          this.stop(key);
          return;
        }
      }
      // A scripted volume command can arrive during download/decode.
      // Keep that ramp instead of resetting the gain when the clip is ready.
      beginLevel(when);
      // Schedule both parts on the audio clock. Only the B section loops.
      const schedule=(buffer:AudioBuffer|null,i:number)=>{
        if (!buffer || i<clip.offset.part) return;
        const seconds=i===clip.offset.part ? clip.offset.seconds : 0;
        const src=this.source(key,clip,buffer,loop && i===buffers.length-1);
        try { src.start(when,seconds); }
        catch (error) {
          // A refused node was never started. stop() on that node throws
          // InvalidStateError and would mask the actual playback failure.
          clip.sources=clip.sources.filter(source=>source!==src);
          src.disconnect();
          throw error;
        }
        when+=buffer.duration-seconds;
      };
      buffers.forEach(schedule);
      if ((load && this.voiceLoad===load) || (key==="voice0" && complete)) {
        this.clearVoiceLoad();
        this.watchVoice(ctx,clip);
      }
      if (tail && clip.awaitingTail && clip.clock) {
        // Give the loop its own download deadline while the intro plays.
        clearTimeout(deadline);
        deadline=setTimeout(expire,30000);
        const second=await this.buffer(tail,clip.abort.signal);
        if (this.channels.get(key)!==clip) return;
        clip.awaitingTail=false;
        clip.clock.lengths[1]=second.duration;
        if (ctx.currentTime>when) {
          // Preserve every sample even if the tail missed its deadline.
          when=ctx.currentTime;
          clip.offset={part:1,seconds:0};
          clip.clock.started=when;
        }
        schedule(second,1);
      }
    } catch (err) {
      if (this.channels.get(key)!==clip) return;
      failVoice(err);
      // An unavailable loop must not cut off an already audible intro.
      if (clip.awaitingTail && clip.sources.length) clip.awaitingTail=false;
      else this.stop(key,0,"failed");
      console.warn("Audio load failed",url,err);
    } finally { clearTimeout(deadline); void sync?.(); }
  }

  // SEP mode 1 prepares a track, sometimes several seconds before mode 2.
  prepareSe(url:string,ch:number) {
    if (!this.ensure()) return;
    this.prepared.get(ch)?.abort.abort();
    const abort=new AbortController();
    const timeout=setTimeout(()=>abort.abort(),30000);
    const data=this.buffer(url,abort.signal).catch(()=>null).finally(()=>clearTimeout(timeout));
    this.prepared.set(ch,{url,abort,data});
  }

  playTogether(parts:SoundPart[]) {
    const ctx=this.ensure();
    if (!ctx || !parts.length) return;
    // Decodes may finish out of order. Each track arrives once, including a
    // failed or cancelled track, so the rest can still start in phase.
    let remaining=parts.length;
    let release!:(time:number)=>void;
    const ready=new Promise<number>(resolve=>{release=resolve;});
    const concert:Concert|undefined=parts.some(p=>p.concert)?{}:undefined;
    let timeout:ReturnType<typeof setTimeout>|undefined;
    const start=()=>{
      clearTimeout(timeout);
      if (concert?.anchor!==undefined) return;
      const when=ctx.currentTime+.02;
      if (concert) concert.anchor=when;
      release(when);
    };
    // Never hold automatic dialogue for the 30 s transfer watchdog. A
    // suspended or muted context must not delay the script at all.
    if (concert) {
      if (ctx.state==="running" && this.volumes.se) timeout=setTimeout(start,2000);
      else start();
    }
    return Promise.all(parts.map(({url,ch,loop,vol,fadeMs,offset})=>{
      let arrived=false;
      const sync=()=>{
        if (!arrived && --remaining===0) start();
        arrived=true;
        return ready;
      };
      this.lastSe=url;
      this.sePlays++;
      const part=this.prepared.get(ch);
      this.prepared.delete(ch);
      if (part && part.url!==url) part.abort.abort();
      return this.start("se","se"+ch,url,loop,vol,fadeMs,{sync,offset,concert,
        prepared:part?.url===url ? part : undefined});
    }));
  }

  playBgm(url:string,fadeMs=0,tail?:string,loop=true,vol=1,position?:MusicPosition) {
    const current=this.channels.get("bgm");
    if (!position && this.ctx?.state!=="closed" && current?.url===url && current.tail===tail && current.loop===loop) {
      this.level("bgm",vol,fadeMs);
      return;
    }
    return this.start("bgm","bgm",url,loop,vol,fadeMs,{tail,offset:position});
  }
  stopBgmNow(){ this.stop("bgm"); }
  playSe(url:string,ch?:number,loop=false,vol=1,fadeMs=0) {
    this.lastSe=url;
    this.sePlays++;
    return this.start("se",ch===undefined ? "fx"+(this.effectId++%8) : "se"+ch,url,loop,vol,fadeMs);
  }
  playVoice(url:string,ch=0,loop=false,vol=1,offset?:MusicPosition) {
    if (!ch) this.lastVoice=url;
    this.voicePlays++;
    return this.start("voice","voice"+ch,url,loop,vol,0,{offset});
  }
  replayVoice(url:string):Promise<ReplayResult> {
    this.lastVoice=url;
    this.voicePlays++;
    return new Promise(resolve=>{
      void this.start("voice","voice0",url,false,1,0,{complete:resolve})
        .catch(()=>resolve("failed"));
    });
  }
  stopReplay() {
    if (this.channels.get("voice0")?.complete) this.stop("voice0",12);
  }
  voiceBusy(channel=0) {
    const clip=this.channels.get("voice"+channel);
    return this.ctx?.state==="running" && !!clip && !clip.loop;
  }
  // Auto and timed dialogue already observe text and page timing. A
  // network request alone shouldn't hold a completed line for 30 s.
  // Explicit script waits and preload observers still use voiceBusy().
  voicePlaying(url?:string) {
    const clip=this.channels.get("voice0");
    return !!clip && (!url || clip.url===url) && this.voiceBusy() && clip.sources.length>0 && !!this.volumes.voice &&
      !!clip.gain.gain.value && this.speakers.get(this.performer(clip.url))?.gain.value!==0;
  }
  voicesReady(urls:string[]) {
    return urls.every(url=>this.pool(url).has(url));
  }
  // Only an already scheduled, audible line has a predictable quiet
  // network window. A replay, a pending decode or a muted actor does not.
  voiceWindow(url:string) {
    const clip=this.channels.get("voice0");
    if (!this.ctx || this.ctx.state!=="running" || !this.volumes.voice || !clip?.clock ||
        !clip.sources.length || clip.url!==url || clip.complete || clip.loop ||
        !clip.gain.gain.value || this.speakers.get(this.performer(url))?.gain.value===0) return;
    const elapsed=this.ctx.currentTime-clip.clock.started;
    return {elapsed,remaining:clip.clock.lengths[0]-clip.offset.seconds-elapsed};
  }
  effectBusy(channel:number) {
    const clip=this.channels.get("se"+channel);
    return this.ctx?.state==="running" && !!clip && !clip.loop;
  }
  effectLoading(channel:number) {
    const clip=this.channels.get("se"+channel);
    return !!clip && !clip.sources.length;
  }
  get effectStarting() {
    for (const [key,clip] of this.channels)
      if (key.startsWith("se") && !clip.sources.length) return true;
    return false;
  }
  private paused=false;
  suspend() {
    this.paused=true;
    const ctx=this.ctx;
    if (ctx?.state==="running") void ctx.suspend().then(()=>{
      if (this.ctx===ctx && !this.paused && ctx.state==="suspended") this.resume();
    }).catch(()=>{});
  }
  resume() {
    if (typeof document!=="undefined" && document.hidden) return;
    this.paused=false;
    const ctx=this.ctx?.state==="closed" ? this.ensure() : this.ctx;
    if (ctx && (ctx.state==="suspended" || String(ctx.state)==="interrupted"))
      void ctx.resume().then(()=>{
        if (this.ctx===ctx && this.paused && ctx.state==="running") this.suspend();
      }).catch(()=>{});
  }
  setBgmDuck(on:boolean) {
    this.duck=on;
    if (this.ctx) ramp(this.buses.bgm.gain,this.volumes.bgm*(on ? .3 : 1),300,this.ctx.currentTime);
  }
  level(key:string,value:number,ms:number) {
    const clip=this.channels.get(key);
    if (!clip || !this.ctx) return;
    clip.volume=value;
    if (!clip.sources.length && !clip.clock) clip.pendingLevel={vol:value,ms};
    else ramp(clip.gain.gain,value,ms,this.ctx.currentTime);
  }
}

export const audio = new AudioManager();
