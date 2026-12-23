// Regression tests for resuming dialogue and choices without bypassing authored waits.
// Use a separate context and the normal presentation clock, not reduced motion.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { chromium } from "playwright-core";
import { newRoute } from "../src/engine/flow.ts";
import { cleanText } from "../src/engine/text.ts";
import { exportSave, importSave } from "../src/engine/store.ts";
import { previewFast } from "./preview_fast.mjs";

const server = process.env.BASE ? null : await previewFast(0);
const base = process.env.BASE ?? "http://127.0.0.1:"+server.httpServer.address().port+"/";
const browser = await chromium.launch({executablePath:process.env.CHROME ?? [
  "C:/Program Files/Google/Chrome/Application/chrome.exe", "/usr/bin/google-chrome", "/usr/bin/chromium",
].find(existsSync)});
const read = file => readFileSync(new URL("../public/"+file,import.meta.url),"utf8");
const scenes = ["1008","2003","2019","2501"];
const programs = new Map(scenes.map(id=>[id, JSON.parse(read("data/scenario/"+id+".json"))]));
const scripts = new Map();
for (const scene of scenes) {
  const path="data/scripts/root/"+scene+".txt";
  scripts.set(path,read(path).split(","));
}
const tokenText = (scene,token)=>cleanText(scripts.get("data/scripts/root/"+scene+".txt")[token]);
const route = newRoute([0,1,4]);
route.g[8]=route.g[9]=route.g[10]=3;

try {
  const p = await browser.newPage({
    viewport:{width:1280,height:800}, reducedMotion:"no-preference", serviceWorkers:"block", hasTouch:true,
  });
  p.setDefaultTimeout(9000);
  const errors=[];
  p.on("pageerror",e=>errors.push(e.message));
  await p.route(/\/t?v\d{6}/i,r=>r.abort());
  const button = name=>p.getByRole("button",{name,exact:true});
  const menu = p.locator(".menu-overlay");
  const save = ()=>p.evaluate(()=>JSON.parse(localStorage.getItem("wa2.save.auto")));
  const key = name=>p.keyboard.press(name);
  const controls = async()=>{ await button("菜单").tap(); await button("设定").tap(); };
  const resume = async()=>{ await button("关闭").tap(); await button("继续").tap(); };
  const flags = ()=>p.evaluate(()=>JSON.parse(localStorage.getItem("wa2.flags")));
  const options = p.locator(".story-choices button");
  const at = async (scene,token)=>{
    await p.waitForFunction(([scene,token])=>{
      const s=JSON.parse(localStorage.getItem("wa2.save.auto"));
      return window.__wa2?.scene===scene && s?.version===1 && s.scene===scene &&
        s.cursor.token===token && s.scope==="root" && s.idx===window.__wa2.idx;
    },[scene,token]);
    const s=await save();
    assert.equal(await p.locator("html").getAttribute("lang"),"zh-CN");
    if (s.cursor.kind==="line") {
      const text=tokenText(scene,token);
      assert.equal(s.label,text.slice(0,48));
      assert.equal(await p.locator(".dialogue-body").textContent(),text);
      assert.deepEqual(await p.locator(".dialogue-speaker").allTextContents(),
        s.speaker ? [tokenText(scene,s.speaker)] : []);
    }
    await importSave(exportSave(s),scenes,programs,scripts);
    return s;
  };
  const seed = async(scene,token,extra={})=>{
    const idx=programs.get(scene).ops.findIndex(o=>o.t==="line"?o.token===token:o.options?.[0].token===token);
    assert(idx>=0);
    const blob={scene,scope:"root",idx,route,sprites:{},bg:null,filter:null,at:"",label:"",...extra};
    await p.evaluate(blob=>{
      localStorage.setItem("wa2.save.auto",JSON.stringify(blob));
      localStorage.setItem("wa2.flags",JSON.stringify(blob.route.flags));
      localStorage.setItem("wa2.settings",JSON.stringify({textSpeed:48}));
    },blob);
    await p.goto(base+"?motion="+scene+"-"+token);
    await p.getByRole("button",{name:/自动档/}).tap();
    return at(scene,token);
  };
  await p.goto(base);

  // The client keeps the first row dimmed. Enter must select original ID 2.
  await seed("2003",245,{route:newRoute()});
  assert.deepEqual(await options.allTextContents(),["这家伙，难对付啊","和她在一起总觉得很舒服"]);
  assert.deepEqual(await options.evaluateAll(bs=>bs.map(b=>b.disabled)),[true,false]);
  await key("Enter");
  await p.waitForFunction(()=>JSON.parse(localStorage.getItem("wa2.save.auto"))?.route?.g[14]===2);
  assert.equal((await save()).route.g[9],1);
  assert.deepEqual(await flags(),[]);

  await seed("2019",5,{speaker:4});
  assert.equal(await p.locator(".dialogue-speaker").textContent(),"店员");
  await p.locator(".dialogue.revealed").waitFor();
  await key("Space");
  const next=await at("2019",7);
  assert.equal(next.history.length,1);
  assert.equal(next.history[0].speaker,"店员");
  assert(next.sound.voice0.url.endsWith("/v05317.ogg"));
  await controls();
  await p.reload();
  const resumed=await at("2019",7);
  assert.deepEqual(resumed.history,next.history);
  assert.deepEqual(resumed.route,route);
  assert.equal(resumed.sound.voice0.url,next.sound.voice0.url);

  // A music-synchronized wait cannot become a new save point.
  const synced=await seed("1008",402,{clockMs:0});
  await p.locator(".dialogue.revealed").waitFor();
  await key("Space");
  await p.waitForFunction(i=>window.__wa2.idx>i,synced.idx);
  await controls();
  await button("关闭").tap();
  await button("存档").tap();
  await menu.getByRole("button",{name:"存",exact:true}).first().tap();
  assert.equal(await p.evaluate(()=>localStorage.getItem("wa2.save.0")),null);
  assert.deepEqual(await save(),synced);
  await button("关闭").tap();
  await button("继续").tap();
  await key("Space");
  const afterWait=await at("1008",403);
  assert(afterWait.clockMs>=12850);
  assert.deepEqual(afterWait.history.map(h=>h.text),[tokenText("1008",402)]);
  assert.deepEqual(afterWait.route,route);
  await p.reload();
  const reloaded=await at("1008",403);
  assert(reloaded.clockMs>=afterWait.clockMs);
  assert.deepEqual(reloaded.history,afterWait.history);

  await seed("2019",1496);
  await p.locator(".dialogue.revealed").waitFor();
  await key("Space");
  const decision=await at("2019",1497);
  assert.equal(decision.cursor.kind,"choice");
  await p.reload();
  await at("2019",1497);
  const cn=["给千晶打电话","去编辑部露面","那种事情，怎么能够去考虑"];
  assert.deepEqual(await options.allTextContents(),cn);
  await key("ArrowDown");
  await controls();
  assert.equal(await options.nth(1).getAttribute("data-highlighted"),"true");
  await resume();
  await key("Enter");
  await options.first().waitFor({state:"detached"});
  await controls();
  const previous=await save();
  assert.equal(previous.cursor.kind,"choice");
  assert.equal(previous.scope,"root");
  await resume();
  await key("Space");
  const chosen=await at("2501",5);
  assert.equal(chosen.route.trail.value,2);
  assert.deepEqual(chosen.route.flags,route.flags);
  assert.deepEqual(chosen.history.map(l=>l.text),[tokenText("2019",1496),"▶ "+cn[1]]);
  await p.reload();
  assert.deepEqual((await at("2501",5)).history,chosen.history);
  await button("阅读历史").tap();
  assert.equal(await p.locator(".history-line").count(),3);
  await button("重选").tap();
  const replay=await at("2019",1497);
  assert.deepEqual(replay.history,decision.history);
  assert.deepEqual(replay.route,decision.route);
  assert.deepEqual(await options.allTextContents(),cn);
  // The private history entry must describe a recoverable stop. A refresh during the target
  // scene's opening fade used to reset all counters and erase prior history.
  await button(cn[1]).tap();
  await options.first().waitFor({state:"detached"});
  await key("Space");
  await p.waitForFunction(()=>window.__wa2?.scene==="2501" && !window.__wa2.line);
  assert.deepEqual(await p.evaluate(()=>[location.hash,history.state?.__wa2Scene]),["","2019"]);
  assert.deepEqual(await save(),replay);
  await p.reload();
  // The pending decision is replayed once. Speed up its authored wait, but
  // never submit the selection again or advance the destination's first line.
  await p.waitForFunction(idx=>window.__wa2?.scene==="2019" && window.__wa2.idx>idx &&
    !window.__wa2.choices && !window.__wa2.line,replay.idx);
  assert.deepEqual(await save(),replay);
  await key("Space");
  const completed=await at("2501",5);
  assert.deepEqual(await p.evaluate(()=>[location.hash,history.state?.__wa2Scene]),["","2501"]);
  assert.deepEqual(completed.route,chosen.route);
  assert.deepEqual(completed.history.map(l=>l.text),[tokenText("2019",1496),"▶ "+cn[1]]);
  assert.equal(completed.history.filter(l=>l.stop?.cursor.kind==="choice").length,1);
  await key("PageUp");
  const interrupted=await at("2019",1497);
  assert.deepEqual(interrupted.history,decision.history);
  assert.deepEqual(interrupted.route,decision.route);
  assert.deepEqual(await options.allTextContents(),cn);
  assert.deepEqual(await p.evaluate(()=>[location.hash,history.state?.__wa2Scene]),["","2019"]);
  assert.deepEqual(await flags(),route.flags);
  assert.deepEqual(errors,[]);
  console.log("Speaker, locked option IDs, waits, selection highlight, reload and rewind passed");
} finally { await browser.close(); await server?.close(); }
