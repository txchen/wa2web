// node tools/test_glyphs.mjs [--all]. Exercise the actual reader font stack
// on this host, then check the raster of every non-space scenario character.
import assert from "node:assert/strict";
import {chromium,firefox,webkit} from "playwright-core";
import {createServer} from "vite-plus";
import {readFileSync,existsSync} from "node:fs";
import {cleanText} from "../src/core/text.ts";
const data=path=>readFileSync("public/data/"+path,"utf8");
const glyphs=new Map();
const ids=JSON.parse(data("manifest.json")).scripts.root;
for (const id of ids) {
  const {ops}=JSON.parse(data("scenario/"+id+".json"));
  const tokens=data("scripts/root/"+id+".txt").split(",");
  function check(index) {
    const text=cleanText(tokens[index]);
    for(const c of text) if(!/\s/u.test(c)&&!glyphs.has(c)) glyphs.set(c,id+":"+index);
  }
  for(const op of ops) {
    if (op.t==="line" || (op.t==="speaker"&&op.token)) check(op.token);
    if (op.t==="choice") for(const option of op.options) check(option.token);
  }
}

async function check(browser,fontFamily) {
  const page=await browser.newPage({locale:"zh-CN",viewport:{width:390,height:844},serviceWorkers:"block"});
  try {
    await page.addInitScript(settings=>localStorage.setItem("wa2.settings",JSON.stringify(settings)),
      {fontFamily,textSpeed:48});
    await page.route(/\.(png|webp|jpe?g)(\?|$)/i,r=>r.fulfill({contentType:"image/svg+xml",
      body:'<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"/>'}));
    await page.route("**/assets/audio/**",r=>r.abort());
    await page.goto(base+"#scene=2003");
    await page.locator(".dialogue.revealed").waitFor({timeout:18000});
    const host=page.locator(".dialogue-body");
    assert((await host.textContent()).includes("对方给你打电话"));
    const {family,locale,missing}=await host.evaluate(async (node,chars)=>{
      await document.fonts.ready;
      const family=getComputedStyle(node).fontFamily;
      const locale=node.closest("[lang]").lang;
      const canvas=document.createElement("canvas");
      canvas.width=canvas.height=64;
      canvas.lang=locale;
      const ctx=canvas.getContext("2d",{willReadFrequently:true});
      ctx.font="40px "+family;
      // Unassigned code points exercise this browser's missing-glyph
      // fallback. Compare alpha masks directly, without font file access.
      function raster(c) {
        ctx.clearRect(0,0,64,64);
        ctx.fillText(c,6,46);
        return ctx.getImageData(0,0,64,64).data;
      }
      const sentinels=["","\u0378","\ufffd","\uffff","\ufa6e"].map(raster);
      function matches(a,b) {
        for(let i=3;i<a.length;i+=4) if(a[i]!==b[i]) return false;
        return true;
      }
      const missing=chars.filter(c=>{
        const mask=raster(c);
        return sentinels.some(other=>matches(mask,other));
      });
      return {family,locale,missing};
    },[...glyphs.keys()]);
    const which=[browser.browserType().name(),fontFamily,glyphs.size].join(" ");
    console.log(which,locale,family,missing.length);
    assert.equal(locale,"zh-CN");
    assert.deepEqual(missing.slice(0,10).map(c=>[c,glyphs.get(c)]),[],which);
  } finally {await page.close();}
}

const server=process.env.BASE?null:await createServer({logLevel:"error",server:{host:"127.0.0.1",port:0,watch:null,hmr:false}});
await server?.listen();
const base=process.env.BASE??server.resolvedUrls.local[0];
const chrome=process.env.CHROME??["C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe","/usr/bin/google-chrome","/usr/bin/chromium"].find(existsSync);
try {
  for(const engine of process.argv.includes("--all")?[chromium,firefox,webkit]:[chromium]) {
    const browser=await engine.launch(engine===chromium?{executablePath:chrome}:undefined);
    try {
      await Promise.all(["sans","serif"].map(family=>check(browser,family)));
    } finally {await browser.close();}
  }
} finally {await server?.close();}
