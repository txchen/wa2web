import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { beforeStop } from "./story_fixture.mjs";
import { previewFast } from "./preview_fast.mjs";

const server=process.env.BASE ? null : await previewFast(0);
const base=process.env.BASE ?? server.resolvedUrls.local[0];
const browser=await chromium.launch({executablePath:process.env.CHROME});
try {
  const p=await browser.newPage({viewport:{width:1366,height:768},reducedMotion:"reduce",serviceWorkers:"block"});
  p.setDefaultTimeout(8000);
  const errors=[];
  p.on("pageerror",e=>errors.push(e.message));
  const button=name=>p.getByRole("button",{name,exact:true}).last();
  const press=key=>p.keyboard.press(key);
  const shot=async name=>{
    if(process.argv.includes("--screenshots")) await p.screenshot({path:".work/track3-shots/"+name+".png"});
  };
  const entries=()=>p.evaluate(()=>JSON.parse(window.__WA2_PROFILE__.exportAll()).entries);
  const openJourney=async()=>{
    await button("读档").click();
    await button("路线图").click();
    await p.locator(".ending-list").waitFor();
  };
  await p.goto(base);
  await openJourney();
  assert.equal(await p.locator(".ending-list [data-grid]>div").count(),11);
  assert.equal(await p.locator(".ending-list .reached").count(),0);
  await shot("endings-fresh");
  await beforeStop(p);
  await press("Space");
  await p.waitForFunction(()=>window.__wa2.choices===3);
  await press("Enter");
  await p.waitForFunction(()=>window.__wa2.scene==="2401" && window.__wa2.line);
  await p.evaluate(()=>localStorage.setItem("wa2.flags","[0,22,24,25,10]"));
  await p.goto(base+"?collection");
  await openJourney();
  assert.equal(await p.locator(".ending-list .reached").count(),4);
  await shot("endings-unlocked");
  await p.locator(".ending-list button").click();
  await p.waitForFunction(()=>window.__wa2?.scene==="2019" && window.__wa2.choices===3);
  console.log("Checklist and recorded branch jump passed");
  await p.goto(base+"?chapter");
  await button("章节选择").click();
  await p.getByText("不计入结局收集").waitFor();
  await shot("chapters");
  await press("Escape");
  await button("回想").click();
  await button("音乐").click();
  assert(await button("音乐").evaluate(async tab=>{
    await Promise.all(tab.getAnimations().map(animation=>animation.finished));
    const style=getComputedStyle(tab);
    return style.borderBottomWidth==="2px" && style.borderBottomColor===style.color;
  }),"Active category should keep its accent underline");
  await button("播放").click();
  const title=()=>p.locator(".transport strong").innerText();
  const first=await title();
  const elapsed=()=>p.locator(".track-time").innerText();
  await p.waitForFunction(()=>/00:0[1-9] \/ \d+:\d+/.test(document.querySelector(".track-time")?.innerText));
  await shot("music-room");
  await press("Enter");
  await button("继续播放").waitFor();
  const paused=await elapsed();
  await p.waitForTimeout(1150);
  assert.equal(await elapsed(),paused);
  await press("Enter");
  await p.waitForFunction(old=>document.querySelector(".track-time").innerText!==old && !document.querySelector(".track-time").innerText.includes("--"),paused);
  await press("ArrowRight");
  await press("Enter");
  assert.notEqual(await title(),first);
  await button("上一首").click();
  assert.equal(await title(),first);
  await p.waitForFunction(()=>document.querySelector(".track-time")?.innerText.startsWith("循环"),null,{timeout:15000});
  await button("暂停").click();
  await button("继续播放").click();
  await p.waitForFunction(()=>/循环.*00:0[1-9] \/ \d+:\d+/.test(document.querySelector(".track-time")?.innerText));
  await press("Escape");
  await p.locator(".album").waitFor({state:"detached"});
  console.log("Music clock, pause, resume and spatial transport passed",paused);

  await p.goto(base+"#scene=2004");
  await p.waitForFunction(()=>window.__wa2?.line);
  await press("Space");
  await p.waitForFunction(()=>window.__wa2.sprCount && !window.__wa2.bgFading);
  await p.waitForLoadState("networkidle");
  await button("存档").click();
  const save=i=>p.locator(".save-row .primary").nth(i).click();
  const thumb=i=>p.locator('[data-slot="'+i+'"] img[src^="blob:"]');
  const sidecar=slot=>p.evaluate(slot=>new Promise((resolve,reject)=>{
    const request=indexedDB.open("wa2.thumbnails");
    request.onerror=()=>reject(request.error);
    request.onsuccess=()=>{
      const get=request.result.transaction("manual").objectStore("manual").get(slot);
      get.onsuccess=()=>resolve(get.result && [get.result.at,get.result.image.type,get.result.image.size]);
      request.result.close();
    };
  }),slot);
  await save(0);
  assert.deepEqual(await thumb(0).evaluate(async img=>{await img.decode();return [img.naturalWidth,img.naturalHeight]}),[320,180]);
  const original=await sidecar(0);
  assert.match(original[1],/^image\/(webp|jpeg)$/);
  await save(0);
  await button("确认覆盖").click();
  await p.waitForFunction(old=>JSON.parse(localStorage.getItem("wa2.save.0")).at!==old,original[0]);
  await thumb(0).waitFor();
  const updated=await sidecar(0);
  assert.notEqual(updated[0],original[0]);
  await p.evaluate(()=>{
    const put=IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put=function(...args){
      if(this.name==="manual") {
        IDBObjectStore.prototype.put=put;
        window.quotaTest=true;
        throw new DOMException("quota","QuotaExceededError");
      }
      return put.apply(this,args);
    };
  });
  await save(1);
  await p.waitForFunction(()=>window.quotaTest);
  await p.locator('[data-slot="1"] img[src*="assets/"]').waitFor();
  assert.equal(await sidecar(1),undefined);
  const profile=await entries();
  assert(profile["wa2.save.1"]);
  assert(!JSON.stringify(profile).includes("base64"));
  assert.equal(profile["wa2.save.0"].at,updated[0]);
  await shot("save-composited-thumbs");
  await p.locator(".save-more").first().click();
  await button("删除").click();
  await button("确认删除").click();
  await p.locator('[data-slot="0"] .vacant').waitFor();
  assert.equal(await sidecar(0),undefined);
  await p.evaluate(()=>{
    const encode=HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob=function(callback,type,quality){
      if(type==="image/webp") return callback(null);
      return encode.call(this,callback,type,quality);
    };
  });
  await save(2);
  await thumb(2).waitFor();
  assert.equal((await sidecar(2))[1],"image/jpeg");
  await p.evaluate(()=>window.__WA2_PROFILE__.importAll(window.__WA2_PROFILE__.exportAll()));
  assert.equal(await sidecar(2),undefined);
  console.log("Stage thumbnail overwrite, quota fallback, lean profile, delete and import passed",updated);

  await p.goto(base+"?replay");
  await p.evaluate(()=>{
    for(const id of ["1002","1003","2003","3001","5100","5004"]) localStorage.setItem("wa2.read."+id,"AQ==");
    localStorage.setItem("wa2.read.3111","AA==");
  });
  const before=await entries();
  await button("回想").click();
  await button("场景回放").click();
  const scene=id=>p.locator(".replay-group button").filter({hasText:id});
  assert.equal(await scene("3111").count(),0);
  await shot("scene-replay");
  await scene("2003").click();
  await p.waitForFunction(()=>window.__wa2?.scene==="2003" && window.__wa2.line);
  const idx=await p.evaluate(()=>window.__wa2.idx);
  for(const key of ["q","l","Space","Space"]) await press(key);
  await p.waitForFunction(i=>window.__wa2.idx!==i,idx);
  await press("Escape");
  await scene("2003").waitFor();
  assert.deepEqual(await entries(),before);
  await scene("5004").click();
  await p.locator(".replay-exit").waitFor();
  for(let i=0;i<100 && await p.locator(".replay-exit").count();i++) await press("Space");
  await scene("5004").waitFor();
  assert.deepEqual(await entries(),before);
  await press("Escape");
  await p.evaluate(async()=>{
    const blank=JSON.parse(window.__WA2_PROFILE__.exportAll());
    blank.entries={};
    await window.__WA2_PROFILE__.importAll(JSON.stringify(blank));
  });
  await button("回想").click();
  await button("场景回放").click();
  await p.getByText("尚无可回放的场景").waitFor();
  assert.deepEqual(errors,[]);
  console.log("Visited-only replay, isolated manual exit and automatic scene end passed");
} finally {
  await browser.close();
  await server?.close();
}
