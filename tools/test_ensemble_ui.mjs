import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chromium } from "playwright-core";
const base=process.env.BASE??"http://localhost:4174/";
const prefix="assets/audio/voice/root/";
const digits=id=>String(id).padStart(5,"0");
const voice=id=>prefix+"v"+digits(id)+".ogg";

const browser=await chromium.launch({executablePath:process.env.CHROME??[
 "C:/Program Files/Google/Chrome/Application/chrome.exe",
 "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe","/usr/bin/chromium"].find(existsSync)});

try {
  const p=await browser.newPage({reducedMotion:"reduce",serviceWorkers:"block"});
  p.setDefaultTimeout(8000);
  const errors=[];
  p.on("pageerror",e=>errors.push(e.message));
  await p.addInitScript(()=>{
    const start=AudioBufferSourceNode.prototype.start;
    window.starts=[];
    AudioBufferSourceNode.prototype.start=function(when,offset){
      window.starts.push({when,offset});
      return start.apply(this,arguments);
    };
  });
  await p.goto(base+"#scene=2003");
  await p.waitForFunction(()=>!!window.__wa2?.line);
  const [first,late,bad,neighbor]=[728,729,720,733].map(id=>({url:voice(id),file:voice(id).slice(prefix.length)}));
  await p.keyboard.press("Shift");
  await p.waitForFunction(()=>window.__wa2.audioState.ctx==="running");
  const button=name=>p.getByRole("button",{name,exact:true}).first();
  await p.evaluate(async()=>{
    const a=window.__wa2Audio;
    a.stopAll();
    await a.playVoice("assets/audio/voice/root/v00727.ogg",1,true,.6);
  });
  await button("菜单").click();
  await button("设定").click();
  await p.locator(".voice-mixer summary").click();
  await p.locator("#voice-role-3").press("Home");
  await p.waitForFunction(()=>window.__wa2.audioState.active.some(c=>c.key==="voice1" &&
    c.role===3 && c.mix===0 && Math.abs(c.level-.6)<.001));
  await button("重置角色音量").click();
  await p.waitForFunction(()=>window.__wa2.audioState.active.some(c=>c.mix===1));
  let release;
  const stall=new Promise(resolve=>{release=resolve});
  const requests=[];
  let failed=false;
  await p.route(/\/assets\/audio\/voice\/root\//,async route=>{
    const url=new URL(route.request().url());
    const file=url.pathname.split("/").at(-1);
    requests.push({file,search:url.search});
    if(file===late.file) await stall;
    if(!failed && file===bad.file){
      failed=true;
      return route.abort();
    }
    await route.continue();
  });
  const early=p.waitForResponse(response=>response.url().endsWith("/"+prefix+first.file));
  await p.evaluate(urls=>{
    const a=window.__wa2Audio;
    a.stopAll();
    window.starts=[];
    window.parts=urls.map((url,ch)=>({url,
      ch,fadeMs:0,vol:1,loop:true,offset:{part:0,seconds:.2}}));
    for(const c of window.parts) a.prepareSe(c.url,c.ch);
    window.ready=a.playTogether(window.parts);
    a.level("se1",.25,0);
  },[first.url,late.url]);
  try {
    assert((await early).ok());
    await p.waitForTimeout(350);
    assert.deepEqual(await p.evaluate(()=>[window.starts.length,window.__wa2Audio.waitingForEnsemble]),[0,true]);
  } finally { release(); }
  await p.evaluate(()=>window.ready);
  await p.waitForFunction(()=>window.__wa2.audioState.active.some(c=>c.key==="se1" && c.level===.25));
  const paths=()=>requests.map(r=>r.file+r.search);
  assert.deepEqual(paths().sort(),[first.file,late.file].sort());
  const [a,b]=await p.evaluate(()=>window.starts);
  assert.equal(a.when,b.when);
  assert.equal(a.offset,.2);
  assert.equal(b.offset,.2);
  await p.waitForTimeout(120);
  const [x,y]=await p.evaluate(()=>window.parts.map(c=>window.__wa2Audio.position("se"+c.ch,c.url).seconds));
  assert(x>.25 && Math.abs(x-y)<.01);

  const played=await p.evaluate(async url=>{
    const a=window.__wa2Audio;
    await a.playVoice(url,1,true);
    return a.state().active.find(c=>c.key==="voice1");
  },neighbor.url);
  assert.equal(played.url,neighbor.url);
  assert.equal(played.scheduled,1);
  assert.deepEqual(paths().slice(2),[neighbor.file]);
  const beforeFailure=requests.length;
  const status=await p.evaluate(async url=>{
    const a=window.__wa2Audio;
    a.stopAll();
    const [ok,bad]=window.parts;
    await a.playTogether([ok,{...bad,url}]);
    return [a.waitingForEnsemble,a.state().active.map(c=>[c.key,c.scheduled])];
  },bad.url);
  assert.deepEqual(status,[false,[["se0",1]]]);
  assert.deepEqual(paths().slice(beforeFailure),[bad.file],"failed track must not retry by itself");
  const retry=await p.evaluate(async url=>{
    const a=window.__wa2Audio;
    const [ok,bad]=window.parts;
    await a.playTogether([ok,{...bad,url}]);
    return [a.waitingForEnsemble,a.state().active.map(c=>[c.key,c.url,c.scheduled])];
  },bad.url);
  assert.deepEqual(retry,[false,[["se0",first.url,1],["se1",bad.url,1]]]);
  assert.equal(requests.length,beforeFailure+2);
  assert.equal(requests.at(-1).file,bad.file);
  assert.equal(requests.at(-1).search,"");
  assert.deepEqual(errors,[]);
  console.log("Live character mix, deferred gain, shared Web Audio onset, offsets, cache and retry passed",
    "direct voices");
}finally{await browser.close()}
