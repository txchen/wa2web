import { chromium } from "playwright-core";
import { existsSync } from "node:fs";
import assert from "node:assert/strict";

const browser = await chromium.launch({executablePath:process.env.CHROME ?? [
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/chromium", "/usr/bin/google-chrome",
].find(existsSync)});
const base = process.env.BASE ?? "http://localhost:4174/";
const errors = [];
try {
  const p = await browser.newPage({viewport:{width:1280,height:768}, reducedMotion:"reduce",
    hasTouch:true,isMobile:true,serviceWorkers:"block"});
  p.on("pageerror", e=>errors.push(e.message));
  p.setDefaultTimeout(6500);
  const modal = p.getByRole("dialog",{name:"系统设置"});
  const btn = name => p.getByRole("button",{name,exact:true});
  const slider = name => modal.getByRole("slider",{name});
  const preview = modal.locator(".replica .dialogue-body");
  const text = p.locator(".app > .stage .dialogue-body");
  const styles = locator => locator.evaluate(el=>{
    const s = getComputedStyle(el);
    return {
      font:s.fontFamily, size:parseFloat(s.fontSize), height:parseFloat(s.lineHeight),
      background:getComputedStyle((el.closest(".dialogue") || el).querySelector(".snow-field")).opacity,
    };
  });
  const open = async()=>{
    await btn("菜单").tap();
    await btn("设定").tap();
    await modal.waitFor();
  };
  const close = async()=>{
    await modal.getByRole("button",{name:"关闭",exact:true}).tap();
    await modal.waitFor({state:"detached"});
    await p.keyboard.press("Escape");
  };
  const shot = name => process.env.SHOTS && p.screenshot({path:process.env.SHOTS+"/"+name+".png"});
  await p.goto(base+"#scene=2003");
  await p.waitForSelector(".dialogue.revealed");
  const start = await styles(text);
  const idx = await p.evaluate(()=>window.__wa2.idx);
  assert(Math.abs(start.height/start.size-1.6)<.01);
  assert.equal(start.background,"0.9");
  await open();
  assert.deepEqual(await styles(preview), start);
  await btn("宋体").tap();
  await slider("阅读字号").press("ArrowRight");
  await slider("正文行距").press("End");
  await slider("不透明度").press("Home");
  const adjusted=await styles(preview);
  assert(adjusted.font.includes("SimSun"));
  assert(Math.abs(adjusted.size/start.size-1.05)<.001);
  assert(Math.abs(adjusted.height/adjusted.size-1.6*1.5)<.01);
  assert.equal(adjusted.background,"0.4");
  assert.deepEqual(await styles(text), adjusted);
  await shot("settings-adjusted");
  await close();
  assert.equal(await p.evaluate(()=>window.__wa2.idx),idx);
  await p.reload();
  await p.waitForSelector(".dialogue.revealed");
  assert.deepEqual(await styles(text),adjusted);
  await p.setViewportSize({width:320,height:568});
  await p.waitForSelector(".stage[data-layout=portrait]");
  const portrait=await styles(text);
  assert.equal(portrait.background,"0.4");
  assert(Math.abs(portrait.height/portrait.size-1.7*1.5)<.01);
  await open();
  await slider("阅读字号").press("End");
  for(const [width,height] of [[320,568],[390,844],[568,320],[844,390],[768,1024]]) {
    await p.setViewportSize({width,height});
    await modal.locator(".settings-scroll").evaluate(el=>el.scrollTo(0,0));
    await p.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
    assert(await modal.evaluate(el=>{
      const scroll=el.querySelector(".settings-scroll");
      const r=el.getBoundingClientRect();
      const sample=el.querySelector(".preview-box").getBoundingClientRect();
      return scroll.scrollWidth<=scroll.clientWidth+1 && r.left>=0 && r.right<=innerWidth
        && r.top>=0 && r.bottom<=innerHeight && sample.width>100 && sample.height>45;
    }), "settings did not fit "+width+"x"+height);
    await shot("settings-"+width);
    await modal.getByRole("tab",{name:"声音"}).tap();await slider("音效").scrollIntoViewIfNeeded();
    assert(await slider("音效").evaluate(el=>{
      const r = el.getBoundingClientRect();
      return document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===el;
    }), "audio slider unreachable at "+width);
    await modal.getByRole("tab",{name:"阅读与显示"}).tap();assert(await modal.locator("footer button").last().isVisible());
  }
  await btn("恢复本页默认").tap();await btn("确认恢复").tap();
  await close();
  await p.setViewportSize({width:1280,height:768});
  await p.waitForSelector(".stage[data-layout=desktop]");
  assert.deepEqual(await styles(text),start);
  await p.evaluate(()=>localStorage.setItem("wa2.settings", JSON.stringify({
    textSize:564,lineSpacing:-20,dialogOpacity:"bad",fontFamily:"injected"
  })));
  await p.reload();
  await p.waitForSelector(".dialogue.revealed");
  const safe=await styles(text);
  assert.equal(safe.font,start.font);
  assert.equal(safe.background,start.background);
  assert(Math.abs(safe.size/start.size-1.5)<.001);
  assert(Math.abs(safe.height/safe.size-1.6*.9)<.01);
  assert.deepEqual(errors,[]);
  console.log("Typography preview, live updates, persistence, limits, reset and mobile scrolling passed");
} finally { await browser.close(); }
