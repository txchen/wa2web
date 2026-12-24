// BASE=http://localhost:4174/ node tools/test_voiced_exit.mjs
// A gated direct voice request must not compete with the next chapter.
import assert from "node:assert/strict";
import {existsSync} from "node:fs";
import {chromium} from "playwright-core";
import {newRoute} from "../src/engine/flow.ts";

const base=process.env.BASE??"http://localhost:4174/";
const browser=await chromium.launch({executablePath:process.env.CHROME??[
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome","/usr/bin/chromium",
].find(existsSync)});
const incoming=/\/(?:1008|1010)\.(?:txt|json)$|\/b(?:102010|103800)\.png$|\/catch_IC\.png$|\/(?:bgm0002[45]\.ogg|se00307[-.])/;

async function exercise(mode) {
  const p=await browser.newPage({serviceWorkers:"block",locale:"zh-CN",
    viewport:{width:390,height:844},hasTouch:true,isMobile:true});
  const short=mode==="short",silent=mode==="silent";
  const scene=short?"1009_030":"1007",idx=short?332:silent?4598:4590;
  const blob={scene,idx,scope:"root",route:newRoute(),sprites:{},bg:null,filter:null,at:"",label:""};
  const voice=Promise.withResolvers();
  const traffic=[],errors=[],clips=[];
  const advance=()=>p.touchscreen.tap(180,150);
  const revealed=idx=>p.waitForFunction(i=>window.__wa2?.idx===i && document.querySelector(".dialogue.revealed"),idx);
  try {
    p.setDefaultTimeout(9000);
    p.on("pageerror",e=>errors.push(e.message));
    p.on("request",req=>{
      const path=new URL(req.url()).pathname;
      if (incoming.test(path)) traffic.push(path);
    });
    await p.route(/\/audio\/voice\/ic\//,async route=>{
      clips.push(route.request().url());
      await voice.promise;
      if (!p.isClosed()) await route.continue();
    });
    await p.addInitScript(({mode,blob})=>{
      localStorage.setItem("wa2.save.auto",JSON.stringify(blob));
      const link=Object.assign(new EventTarget(),{effectiveType:mode==="2g"?"2g":"3g",
        type:"cellular",rtt:160,saveData:mode==="saver"});
      Object.defineProperty(navigator,"connection",{value:link});
      const trace=window.exitTrace={};
      const start=AudioBufferSourceNode.prototype.start;
      AudioBufferSourceNode.prototype.start=function(...args) {
        const result=start.apply(this,args);
        if (window.__wa2Audio?.state().active.some(c=>
          c.key==="voice0" && /\/v0(?:4097|4988)\.ogg$/.test(c.url))) {
          trace.duration=this.buffer.duration;
        }
        return result;
      };
    },{mode,blob});
    await p.goto(base);
    await p.getByRole("button",{name:/自动档/}).click();
    await revealed(idx);
    if (silent) {
      await p.waitForTimeout(1800);
      assert.deepEqual(clips,[]);
      assert.deepEqual(traffic,[],"restoring the silent final line started a hint");
      return;
    }
    await advance();
    await p.waitForFunction(i=>window.__wa2?.idx===i && !!window.__wa2.line,short?335:4594);
    await p.waitForTimeout(650);
    assert.equal(clips.length,1,"missing or repeated voice transfer");
    assert.deepEqual(traffic,[],"preload competed with the voice transfer");
    assert.equal(await p.evaluate(()=>window.exitTrace.duration),undefined);
    voice.resolve();
    await p.waitForFunction(()=>window.exitTrace.duration>0);
    const duration=await p.evaluate(()=>window.exitTrace.duration);
    assert(Math.abs(duration-(short?2.523:9.731))<.1,"unexpected voice duration "+duration);
    await p.waitForTimeout(short?2800:1500);
    assert.deepEqual(traffic,[],mode+" should not predict a chapter on a constrained link");
  } finally {
    voice.resolve();
    await p.close();
    assert.deepEqual(errors,[],mode);
  }
}

try {
  await Promise.all(["3g","short","silent","2g","saver"].map(exercise));
  console.log("Direct voice delivery, silent restore and network opt-outs passed");
} finally { await browser.close(); }
