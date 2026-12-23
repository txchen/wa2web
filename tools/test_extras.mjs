import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { chromium } from "playwright-core";
import { extraChapter, extraSeries } from "../src/engine/extras.ts";
import { previewFast } from "./preview_fast.mjs";

const read = path => readFileSync(new URL("../public/" + path, import.meta.url), "utf8");
assert.equal(extraChapter("1001"), null);
assert.equal(extraChapter("5005"), null);
assert.equal(extraSeries.length, 2);
for (const [bookIndex, book] of extraSeries.entries()) {
  if (!bookIndex) assert(read("manual/scenario2.htm").includes(book.title));
  assert.equal(book.chapters.length, 5);
  for (const [chapterIndex, item] of book.chapters.entries()) {
    assert.equal(item.scene, String(5000 + 100 * bookIndex + chapterIndex));
    const {ops} = JSON.parse(read("data/scenario/" + item.scene + ".json"));
    const first = ops.find(op => op.t === "line");
    const token = read("data/scripts/root/"+item.scene+".txt").split(",")[first.token];
    const heading = token.split("\\k")[0].trim();
    assert.deepEqual(extraChapter(item.scene), {series:book.title,chapter:heading});
  }
}

const server = process.env.BASE ? null : await previewFast(0);
const base = process.env.BASE ?? "http://127.0.0.1:" + server.httpServer.address().port + "/";
const browser = await chromium.launch({executablePath:process.env.CHROME ?? [
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/chromium", "/usr/bin/google-chrome",
].find(existsSync)});
try {
  const page = await browser.newPage({hasTouch:true, reducedMotion:"reduce", serviceWorkers:"block"});
  const requests = [], errors = [];
  page.setDefaultTimeout(5000);
  page.on("pageerror", err => errors.push(err.message));
  page.on("request", req => {
    if (/\/scripts\/root\/5\d+\.txt/.test(req.url())) requests.push(req.url());
  });
  await page.route(/\/t?v\d{6}/i, r => r.abort());
  const open = page.getByRole("button",{name:"追加",exact:true});
  const chooser = page.getByRole("dialog",{name:"追加短篇"});
  const chapters = chooser.locator(".exlist button");
  await page.goto(base);
  for (const [width,height] of [[240,320],[320,568],[390,196],[568,260],[665,310],[1366,768]]) {
    await page.setViewportSize({width,height});
    await open.tap();
    await chooser.waitFor();
    assert.equal(await chapters.count(), 10);
    assert.deepEqual(await chooser.locator("h3").allTextContents(), extraSeries.map(b=>b.title));
    assert(await chooser.locator(".exlist").evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    for (let i=0; i<10; i++) {
      if (i) await page.keyboard.press("ArrowDown");
      const item = extraSeries[Math.floor(i/5)].chapters[i%5];
      const el = chapters.nth(i);
      assert.equal(await el.getAttribute("data-scene"), item.scene);
      assert.equal(await el.getAttribute("aria-label"), item.title);
      assert.equal(await el.textContent(),item.title.replace("　",""));
      assert(await el.evaluate(e=>{
        const r = e.getBoundingClientRect();
        const hit = document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
        return e===document.activeElement && e.contains(hit) && r.height>=44;
      }), "focus and hit test "+width+" "+item.scene);
    }
    await page.keyboard.press("Tab");
    assert(await chooser.locator(".close").evaluate(b=>b===document.activeElement));
    await page.keyboard.press("Escape");
    assert(await open.evaluate(el=>el===document.activeElement));
  }
  assert.equal(requests.length, 0, "Opening the index should not fetch any story scripts");
  await open.tap();
  await chapters.nth(6).tap();
  await page.waitForFunction(()=>window.__wa2?.scene==="5101" && !!window.__wa2.line);
  assert(requests.some(url=>url.endsWith("/scripts/root/5101.txt")));
  assert.deepEqual(errors, []);
  console.log("Extra stories: 10 script headings, keyboard, touch, and six viewports passed");
} finally { await browser.close(); await server?.close(); }
