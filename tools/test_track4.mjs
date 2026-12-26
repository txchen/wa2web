import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { chromium } from "playwright-core";
import { previewFast } from "./preview_fast.mjs";
import { categorizeAsset } from "./build_dist_pack.ts";

const server=await previewFast(0);
const base=server.resolvedUrls.local[0];
const browser=await chromium.launch({executablePath:process.env.CHROME});
try {
  const page=await browser.newPage({viewport:{width:1280,height:720}});
  page.setDefaultTimeout(10000);
  const script="scripts/root/2003.txt";
  const tokens=readFileSync("public/data/"+script,"utf8").split(",");
  tokens[5]="前<R東京都内|とうきょうとない>後"+ "春夏秋冬".repeat(35);
  const body=tokens.join(",");
  await page.route("**/data/"+script,r=>r.fulfill({body,contentType:"text/plain"}));
  await page.route("**/data/manifest.json",async r=>{
    const response=await r.fetch(),json=await response.json();
    json.integrity[script]="sha256-"+createHash("sha256").update(body).digest("base64");
    await r.fulfill({response,json});
  });
  await page.addInitScript(()=>localStorage.setItem("wa2.settings",JSON.stringify({textSpeed:5,textSize:150})));
  await page.goto(base+"#scene=2003");
  await page.waitForSelector(".dialogue ruby",{state:"attached"});
  const result=await page.evaluate(async()=>{
    const ruby=document.querySelector(".dialogue ruby"),body=document.querySelector(".dialogue-body");
    const rect=()=>[document.querySelector(".dialogue"),body,document.querySelector(".topbar")].flatMap(el=>{
      const {x,y,width,height}=el.getBoundingClientRect();return [x,y,width,height];
    });
    const initial=rect(),seen=new Map();
    let drift=0;
    for(let i=0;i<240;i++){
      await new Promise(requestAnimationFrame);
      drift=Math.max(drift,...rect().map((value,j)=>Math.abs(value-initial[j])));
      const length=ruby.firstChild.length;
      seen.set(length,ruby.querySelector("rt").firstChild.length);
      if(length===4) break;
    }
    return {drift,steps:[...seen],lines:initial[7]/parseFloat(getComputedStyle(body).lineHeight)};
  });
  console.log("ADV",result);
  assert.equal(result.drift,0);
  assert(Math.abs(result.lines-Math.round(result.lines))<.01);
  assert.deepEqual(result.steps,[[0,0],[1,2],[2,4],[3,6],[4,8]]);
  await page.close();

  const native=await browser.newPage({serviceWorkers:"block"});
  native.setDefaultTimeout(10000);
  await native.goto(base);
  await native.locator(".startup-link").click();
  await native.waitForFunction(()=>document.querySelector(".startup video")?.currentTime>.1);
  console.log("Startup playback",await native.locator(".startup video").evaluate(v=>[v.videoWidth,v.videoHeight]));
  await native.close();

  const p=await browser.newPage({reducedMotion:"reduce",serviceWorkers:"block"});
  p.setDefaultTimeout(8000);
  const requests=[];
  p.on("request",r=>requests.push(new URL(r.url()).pathname.slice(1)));
  await p.addInitScript(()=>{
    const mse=MediaSource.isTypeSupported.bind(MediaSource);
    MediaSource.isTypeSupported=type=>!type.includes("av01") && mse(type);
    const native=HTMLMediaElement.prototype.canPlayType;
    HTMLMediaElement.prototype.canPlayType=function(type){return type.includes("av01")?"":native.call(this,type)};
  });
  await p.goto(base);
  await p.locator(".startup-link").click();
  await p.getByRole("status").filter({hasText:"AV1"}).waitFor();
  await p.locator(".startup").waitFor({state:"detached"});
  await p.getByRole("button",{name:"开始游戏"}).click();
  await p.waitForFunction(()=>window.__wa2?.idx===12 && window.__wa2.line);
  assert(!requests.some(url=>url.includes("assets/movies/")));
  const media=requests.filter(path=>/^assets\/(bgs|sprites|audio)\//.test(path));
  console.log("Title and prologue",media);
  assert.deepEqual(media.filter(path=>categorizeAsset(path).chunkGroup!=="boot"),[]);
  await p.locator(".notices [role=status]").filter({hasText:"AV1"}).waitFor({state:"detached"});
  console.log("Unsupported AV1 skipped startup and story without movie requests");
} finally {
  await browser.close();
  await server.close();
}
