// Direct RIFF effect preload, cancellation and playback handoff.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { AudioManager } from "../src/output/audio/audio.ts";

const ic="assets/audio/se/ic/se00569.ogg", root=ic.replace("/ic/","/root/");
const other=root.replace("569","568"),third=root.replace("569","567");
const wav=readFileSync("public/"+root);
assert(wav.equals(readFileSync("public/"+ic)));
assert.equal(wav.toString("ascii",0,4),"RIFF");
const calls=[],starts=[];
let contexts=0,decodes=0;
class Device {
  currentTime=12;
  state="running";
  constructor(){contexts++;}
  createGain(){return {connect(){},disconnect(){},gain:{value:1,cancelScheduledValues(){},
    setValueAtTime(v){this.value=v;},linearRampToValueAtTime(v){this.value=v;}}};}
  createBufferSource(){return {connect(){},disconnect(){},stop(){},start(when,offset){
    starts.push([when,offset,this.loop]);
  }};}
  async decodeAudioData(data) {
    assert(wav.equals(Buffer.from(data)));
    decodes++;
    return {length:wav.readUInt32LE(40)/2,numberOfChannels:1,duration:wav.readUInt32LE(40)/96000};
  }
}
globalThis.window={setTimeout:(fn,ms)=>setTimeout(fn,ms).unref()};
globalThis.fetch=(url,{signal,priority})=>{
  const gate=Promise.withResolvers();
  calls.push({url,signal,priority,finish:(data=wav,status=200)=>gate.resolve(new Response(data,{status}))});
  signal.addEventListener("abort",()=>gate.reject(signal.reason),{once:true});
  return gate.promise;
};
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const audio=new AudioManager();
const hints=new AbortController();
await audio.preloadEffect(ic,hints.signal);
window.AudioContext=Device;
audio.volumes.se=0;
await audio.preloadEffect(ic,hints.signal);
audio.volumes.se=1;
await audio.preloadEffect(ic,AbortSignal.abort());
for (const url of ["https://example.invalid/"+ic,ic+"?v=2",ic.replace("/se/","/voice/"),"../"+ic])
  await audio.preloadEffect(url,hints.signal);
assert.equal(calls.length,0);

const first=audio.preloadEffect(ic,hints.signal);
const duplicate=audio.preloadEffect(ic,hints.signal);
const second=audio.preloadEffect(other,hints.signal);
await audio.preloadEffect(third,hints.signal);
assert.deepEqual(calls.map(c=>[c.url,c.priority]),[[ic,"low"],[other,"low"]]);
calls[1].finish();
await second;
assert.equal(contexts+decodes+starts.length,0);
assert.equal(audio.sePlays,0);
// The script starts channel 1 before the first request finishes. The
// movie's cancellation must now discard only the second transfer.
const play=audio.playSe(ic,1,true,40/255,2000);
hints.abort();
audio.cancelEffectPreloads();
assert(!calls[0].signal.aborted && calls[1].signal.aborted);
calls[0].finish(wav);
await Promise.all([first,duplicate,play]);
assert.deepEqual(starts,[[12,0,true]]);
assert.equal(calls.length,2);
assert.equal(decodes,1);
assert.equal(audio.state().active[0].url,ic);
await audio.preloadEffect(ic,new AbortController().signal);
assert.equal(calls.length,2);
audio.stopAll();

// A cancelled hint, including a ready byte buffer, cannot leak into another
// scene. A newly issued hint under the same path survives a late rejection.
for (const cancel of [()=>audio.cancelEffectPreloads(),()=>audio.stopAll(),()=>{
  audio.volumes.se=0; audio.applyVolumes(); audio.volumes.se=1;
}]) {
  const signal=new AbortController().signal;
  const stale=audio.preloadEffect(other,signal);
  const previous=calls.at(-1);
  cancel();
  assert(previous.signal.aborted);
  const next=audio.preloadEffect(other,signal);
  assert.notEqual(calls.at(-1),previous);
  await stale;
  const count=calls.length;
  const active=audio.playSe(other,0);
  assert.equal(calls.length,count);
  audio.stop("se0");
  assert(calls.at(-1).signal.aborted);
  await Promise.all([next,active]);
}
assert.equal(starts.length,1);

// A failed transfer is retried at normal priority even if it was claimed
// before the network rejected it. No speculative retry loop.
{
  const controller=new AbortController();
  const hint=audio.preloadEffect(other,controller.signal);
  const prior=calls.length;
  const active=audio.playSe(other,0);
  calls.at(-1).finish("temporary",503);
  await hint;
  await tick();
  assert.equal(calls.length,prior+1);
  assert.equal(calls.at(-1).priority,"auto");
  assert.equal(calls.at(-1).url,other);
  calls.at(-1).finish();
  await active;
  assert.equal(starts.length,2);
  audio.stopAll();
}
// Repair a damaged speculative download through a fresh request.
{
  const fresh=new AudioManager();
  const hint=fresh.preloadEffect(root,new AbortController().signal);
  const damaged=Buffer.from(wav);
  damaged[damaged.length-1]^=1;
  calls.at(-1).finish(damaged);
  await hint;
  const prior=calls.length;
  const active=fresh.playSe(root,0);
  await tick();
  assert.equal(calls.length,prior+1);
  assert(calls.at(-1).url.startsWith(root+"?wa2-retry="));
  calls.at(-1).finish(wav);
  await active;
  assert.equal(starts.length,3);
  fresh.stopAll();
}
// Existing mode 1 preparation may consume an already downloaded effect.
// It must still defer playback to the synchronized mode 2 instruction.
{
  const hint=audio.preloadEffect(third,new AbortController().signal);
  calls.at(-1).finish();
  await hint;
  const prior=calls.length;
  audio.prepareSe(third,2);
  audio.cancelEffectPreloads();
  await tick();
  assert.equal(starts.length,3);
  await audio.playTogether([{url:third,ch:2,loop:false,vol:1,fadeMs:0,offset:{part:0,seconds:2}}]);
  assert.deepEqual(starts.at(-1),[12.02,2,false]);
  assert.equal(calls.length,prior);
  audio.stopAll();
}
// The saved music's transfer belongs to the restore plan. stopAll discards
// old movie hints but leaves the incoming save free to claim its own bytes.
{
  globalThis.document={hidden:false};
  const fresh=new AudioManager();
  const bgm="assets/audio/bgm/root/bgm00001.ogg";
  const controller=new AbortController();
  const stale=fresh.preloadEffect(ic,new AbortController().signal);
  const previous=calls.at(-1);
  const restore=fresh.prepareRestore([bgm],controller.signal);
  const incoming=calls.at(-1);
  const count=calls.length;
  const active=restore(()=>{
    fresh.stopAll();
    return fresh.playBgm(bgm);
  });
  controller.abort();
  assert(previous.signal.aborted);
  assert(!incoming.signal.aborted);
  incoming.finish();
  await Promise.all([active,stale]);
  assert.equal(calls.length,count);
  assert.equal(fresh.state().bgm,bgm);
  fresh.stopAll();
}
console.log("Direct effect preload, cancellation, repair and synchronized playback passed");
