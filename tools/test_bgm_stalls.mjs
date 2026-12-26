// Drive the audio clock without waiting for real network stalls.
import assert from "node:assert/strict";
import { AudioManager } from "../src/output/audio/audio.ts";
const url="intro", tail="loop";
function setup(duration=4) {
  const audio=new AudioManager();
  const gate=Promise.withResolvers();
  const requested=Promise.withResolvers();
  const nodes=[],requests=[];
  const ctx={
    currentTime:0, state:"running",
    createGain:()=>({connect(){},disconnect(){},gain:{
      value:0,cancelScheduledValues(){},setValueAtTime(v){this.value=v},linearRampToValueAtTime(){},
    }}),
    createBufferSource:()=>{
      const src={connect(){},disconnect(){},start(when,offset,length){Object.assign(this,{when,offset,length})},
        stop(when){this.stopped=true;this.stopAt=when}};
      nodes.push(src);
      return src;
    },
  };
  audio.ctx=ctx;
  audio.buses={bgm:{}};
  audio.buffer=async (key,signal)=>{
    requests.push(key);
    if(key===url) return {duration};
    requested.resolve();
    const data=await gate.promise;
    signal.throwIfAborted();
    return data;
  };
  return {audio,gate,requested:requested.promise,nodes,ctx,requests};
}
{
  const {audio,gate,requested,nodes,ctx}=setup();
  const play=audio.playBgm(url,0,tail);
  await requested;
  assert.equal(nodes.length,1);
  ctx.currentTime=4;
  nodes[0].onended();
  ctx.currentTime=8;
  assert.deepEqual(audio.bgmPosition(url,tail),{part:1,seconds:0});
  gate.resolve({duration:12});
  await play;
  assert.equal(nodes[1].when,8);
  assert.equal(nodes[1].offset,0);
  assert(nodes[1].loop);
  ctx.currentTime=21;
  assert.deepEqual(audio.bgmPosition(url,tail),{part:1,seconds:1});
  audio.stopAll();
}
{
  const {audio,gate,requested,nodes}=setup();
  const play=audio.playBgm(url,0,tail);
  await requested;
  audio.stopBgmNow();
  gate.resolve({duration:12});
  await play;
  assert.equal(nodes.length,1);
  assert(nodes[0].stopped);
  assert.equal(audio.state().bgm,null);
}
for (const resume of [false,true]) {
  const {audio,gate,requested,nodes,ctx}=setup();
  const play=audio.playBgm(url,0,tail);
  await requested;
  const warn=console.warn;
  const warnings=[];
  console.warn=message=>warnings.push(message);
  try {
    gate.reject(new Error("offline"));
    await play;
  } finally {console.warn=warn;}
  assert.deepEqual(warnings,["Audio load failed"]);
  assert(!nodes[0].stopped);
  if (!resume) {
    nodes[0].onended();
    assert.equal(audio.state().bgm,null);
    continue;
  }
  // The audio clock can cross the join before the intro's ended callback runs.
  ctx.currentTime=4;
  assert.deepEqual(audio.bgmClock(),{position:{part:1,seconds:0},duration:0});
  ctx.currentTime=4.5;
  const paused=audio.bgmClock();
  assert(Number.isFinite(paused.position.seconds));
  assert.equal(paused.position.seconds,0);
  audio.stopBgmNow();
  assert(nodes[0].stopped);
  assert.equal(audio.state().bgm,null);
  // Resume from the captured cursor once the loop is available again.
  audio.buffer=async()=>({duration:12});
  await audio.playBgm(url,0,tail,true,1,paused.position);
  assert.equal(nodes[1].offset,0);
  ctx.currentTime+=1;
  assert.deepEqual(audio.bgmClock(),{position:{part:1,seconds:1},duration:12});
  audio.stopAll();
}
for (const part of [0,1]) {
  const {audio,gate,requested,nodes,requests}=setup();
  const play=audio.playBgm(url,0,tail,true,1,{part,seconds:3.75});
  await requested;
  assert.equal(nodes.length,0);
  gate.resolve({duration:12});
  await play;
  assert.deepEqual(requests,part?[tail]:[url,tail]);
  assert.equal(nodes[0].offset,3.75);
  assert.equal(nodes.at(-1).when,part?0:.25);
  audio.stopAll();
}
console.log("Music: late join, cancellation, failed-tail clock and resume, near-end and loop-only restore passed");
