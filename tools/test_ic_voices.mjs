// Audit IC by default. --all covers every voice in every script, including
// parallel cues. Compare each built file with its source and decode it.
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {availableParallelism} from "node:os";
import {Worker,parentPort,workerData} from "node:worker_threads";
import {OggVorbisDecoder} from "@wasm-audio-decoders/ogg-vorbis";
import {voiceUrl} from "../src/output/io/manifest.ts";
import {voiceDuration} from "../src/core/voiceDelivery.ts";
import {playableVoice} from "../src/output/audio/codec.ts";

async function audit(all) {
  const manifest=JSON.parse(await readFile("dist/data/manifest.json","utf8"));
  const clips=new Set();
  let cues=0,parallel=0,lines=0;
  function cue(v) {
    const url=voiceUrl(v.clip);
    assert(url,"unresolved voice "+JSON.stringify(v));
    clips.add(url);
    cues++;
  }
  const scenes=all ? manifest.scripts.root : manifest.icScenes;
  for(const id of scenes) {
    const scene=JSON.parse(await readFile("dist/data/scenario/"+id+".json","utf8"));
    for (const op of scene.ops) {
      if (op.t==="line") lines++;
      if (op.t==="effect" && op.rec.ev==="voice") cue(op.rec);
    }
    for (const v of Object.values(scene.audioBefore??{}).flat()) if (v.ev==="voice") {
      cue(v);
      parallel++;
    }
  }
  assert.equal(clips.size,all?45777:7282);
  const sorted=[...clips].sort();
  const workers=all?Math.min(8,availableParallelism()):1;
  const reports=await Promise.all(Array.from({length:workers},(_,index)=>{
    const job={urls:sorted.slice(Math.floor(index*sorted.length/workers),Math.floor((index+1)*sorted.length/workers))};
    if(workers===1) return check(job);
    return new Promise((resolve,reject)=>{
      const worker=new Worker(new URL(import.meta.url),{workerData:job});
      let report;
      worker.once("message",result=>{report=result;});
      worker.once("error",reject);
      worker.once("exit",code=>code || !report?reject(new Error("Voice audit worker exited "+code)):resolve(report));
    });
  }));
  const failures=reports.flatMap(r=>r.failures),silent=reports.flatMap(r=>r.silent);
  const files=new Set(reports.flatMap(r=>r.files));
  const sum=key=>reports.reduce((total,r)=>total+r[key],0);
  assert.equal(sum("processed"),clips.size);
  console.log({scenes:scenes.length,lines,cues,parallel,unique:clips.size,
    files:files.size,samples:sum("samples"),silent:silent.length,failures:failures.length,
    shortestMs:Math.min(...reports.map(r=>r.shortestMs)),longestMs:Math.max(...reports.map(r=>r.longestMs)),
    largestClip:Math.max(...reports.map(r=>r.largestClip)),durationErrorMs:Math.max(...reports.map(r=>r.durationErrorMs)),
    meanCheckUs:Math.round(sum("checkMs")*1000/clips.size)});
  assert.deepEqual(failures.slice(0,10),[]);
  assert.deepEqual(silent.slice(0,10),[]);
}

async function check({urls}) {
  let samples=0,shortestMs=Infinity,longestMs=0,largestClip=0,durationErrorMs=0,checkMs=0;
  const decoder=new OggVorbisDecoder();
  const failures=[],silent=[];
  const files=new Set();
  await decoder.ready;
  try {
    for(const url of urls) {
      try {
        const data=await readFile("dist/"+url);
        files.add(url);
        assert(data.equals(await readFile("public/"+url)),"changed recording");
        const seconds=voiceDuration(data.buffer.slice(data.byteOffset,data.byteOffset+data.byteLength));
        assert(seconds,"invalid Ogg pages");
        const pcm=await decoder.decodeFile(data);
        assert(!pcm.errors?.length && pcm.samplesDecoded>0 && pcm.channelData.length,"invalid Vorbis stream");
        const ms=pcm.samplesDecoded*1000/pcm.sampleRate;
        const start=performance.now();
        assert(playableVoice({duration:ms/1000,numberOfChannels:pcm.channelData.length,
          getChannelData:i=>pcm.channelData[i]},seconds),"unplayable recording");
        checkMs+=performance.now()-start;
        shortestMs=Math.min(shortestMs,ms);
        longestMs=Math.max(longestMs,ms);
        largestClip=Math.max(largestClip,data.length);
        durationErrorMs=Math.max(durationErrorMs,Math.abs(ms-seconds*1000));
        samples+=pcm.samplesDecoded;
        let peak=0;
        for (const channel of pcm.channelData)
          for (const sample of channel) peak=Math.max(peak,Math.abs(sample));
        if (!(peak>1e-5)) silent.push(url);
      } catch (e) {failures.push([url,String(e)]);}
    }
  } finally {decoder.free();}
  return {processed:urls.length,samples,files:[...files],silent,failures,
    shortestMs,longestMs,largestClip,durationErrorMs,checkMs};
}

if(parentPort) parentPort.postMessage(await check(workerData));
else await audit(process.argv.includes("--all"));
