// One continuous journey from a fresh profile. Only the Gamepad API is mocked:
// no focus(), synthetic clicks, keyboard, save injection or scene test hooks.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { previewFast } from "./preview_fast.mjs";

const server = process.env.BASE ? null : await previewFast(0);
const browser = await chromium.launch({executablePath:process.env.CHROME});
try {
  const page = await browser.newPage({viewport:{width:1280,height:768}, reducedMotion:"reduce", serviceWorkers:"block"});
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  page.setDefaultTimeout(8000);
  await page.addInitScript(() => {
    const pad = window.pad = {connected:true, index:0, mapping:"", axes:[0,0],
      buttons:Array.from({length:17}, () => ({pressed:false}))};
    Object.defineProperty(navigator, "getGamepads", {value:() => [pad]});
  });
  const [A,B,X,Y,LB,RB,LT,RT,View,Start] = [0,1,2,3,4,5,6,7,8,9];
  const [up,down,left,right] = [12,13,14,15];
  const press = (key, frames = 2) => page.evaluate(async ([key, frames]) => {
    for (const pressed of [true,false]) {
      if (Array.isArray(key)) window.pad.axes = pressed ? key : [0,0];
      else window.pad.buttons[key].pressed = pressed;
      for (let i=0; i<(pressed ? frames : 2); i++) await new Promise(done=>requestAnimationFrame(done));
    }
  }, [key,frames]);
  const find = selector => page.locator(selector);
  const button = (name, root=page) => root.getByRole("button", {name, exact:true});
  const focused = locator => locator.evaluate(el => el === document.activeElement);
  const go = async (target, direction=down) => {
    await target.waitFor();
    for (let i=0; i<35; i++) {
      if (await focused(target)) return;
      await press(direction);
    }
    assert.fail(`Could not reach ${target}; focus: ${await page.evaluate(()=>document.activeElement.outerHTML.slice(0,150))}`);
  };
  const choose = async (target, direction) => { await go(target,direction); await press(A); };
  const gone = selector => find(selector).waitFor({state:"detached"});
  const cursor = () => page.evaluate(()=>window.__wa2.idx);
  const mode = (tool, value) => page.waitForSelector(`.topbar [data-tool=${tool}][aria-pressed=${value}]`, {state:"attached"});
  const saved = key => page.evaluate(key=>JSON.parse(localStorage.getItem(key)), key);
  const tab = async (key, name) => {
    await press(key);
    const active = find("[data-pad-tabs] button[aria-pressed=true]:focus");
    assert.match(await active.innerText(), new RegExp(name));
  };
  await page.goto(process.env.BASE ?? server.resolvedUrls.local[0]);
  const title = button("开始游戏");
  await title.waitFor();
  await press([0,.86]);
  assert(await focused(title));
  await press(up);
  assert(await focused(button("播放启动影片")));
  await press(A);
  await find(".startup video").waitFor();
  await press(B);
  await gone(".startup");
  await press(down);
  assert(await focused(title));
  await press(A);
  await find(".videohole video").waitFor();
  await press(A, 36);
  await gone(".videohole");
  await find(".dialogue.revealed").waitFor();
  const first = await cursor();
  await press(Y);
  await find(".hidden-dialogue").waitFor();
  await press(B);
  await gone(".hidden-dialogue");
  await press(LB);
  await mode("auto",true);
  await press(B);
  await mode("auto",false);
  await press(RB);
  await page.getByText(/未读剧情已保护/).waitFor();
  await mode("skip",false);
  assert.equal(await cursor(),first);
  await press(A, 36);
  const second = await cursor();
  assert.notEqual(second,first);
  await press(LT);
  await page.waitForFunction(idx=>window.__wa2.idx===idx,first);
  await page.evaluate(()=>window.pad.buttons[5].pressed=true)
  await mode("skip",true)
  await page.evaluate(()=>window.pad.buttons[5].pressed=false)
  await mode("skip",false)
  await press(RB,20);
  await page.waitForFunction(idx=>window.__wa2.idx===idx,second);
  await mode("skip",false);
  // IC's opening narration is unvoiced. Reach a real voiced line in 1002.
  for (let i=0; i<110 && !await find(".dialogue-replay").count(); i++) await press(A);
  await find(".dialogue-replay").waitFor();
  const voice = await page.evaluate(()=>window.__wa2.voicePlays);
  const line = await cursor();
  await press(RT);
  await page.waitForFunction(n=>window.__wa2.voicePlays>n,voice);
  assert.equal(await cursor(),line);

  await press(X);
  const history = find(".backlog");
  await history.waitFor();
  const scroll = () => history.evaluate(el=>(getComputedStyle(el).overflowY === "visible" ? el.parentElement : el).scrollTop);
  await press(RT);
  assert(await scroll()>0);
  await press(LT);
  assert.equal(await scroll(),0);
  await go(history.locator(".replay").first());
  await press(A);
  await page.waitForFunction(n=>window.__wa2.voicePlays>n,voice+1);
  await press(B);
  await gone(".backlog");
  await press(X);
  await press(B);
  await gone(".backlog");

  await press(Start);
  const menu = find(".reading-menu");
  await choose(button("设定",menu));
  const range = find("#reading-size");
  await go(range);
  const original = Number(await range.inputValue());
  await press(right);
  assert.equal((await saved("wa2.settings")).textSize,original+5);
  await press([-.85,0]);
  assert.equal(Number(await range.inputValue()),original);
  await press(RB);await press(RB);await press(RB);
  const select = find(".input-scroll section").last().locator("select").first();
  await go(select);
  assert.equal(await find(".pad-hint").innerText(),"A 查看历史 · B 返回");
  await press(A);const before = await select.inputValue();
  await press(right);
  assert.notEqual(await select.inputValue(),before);
  await press(B);assert.equal(await select.inputValue(),before);
  await press(B);
  await gone(".settings-panel");
  await choose(menu.locator("[data-tool=qsave]"),up);
  assert.equal((await saved("wa2.save.quick")).idx,line);
  await choose(menu.locator("[data-tool=qload]"),right);
  await gone(".reading-menu");
  await find(".dialogue.revealed").waitFor();
  assert.equal(await cursor(),line);
  await press(Start);
  await choose(button("存档",menu));
  await tab(RB,"快速");await tab(RB,"自动与备份");await tab(LB,"快速");
  await tab(LB,"手动存档");
  const row = find('[data-slot="0"]');
  await choose(row.locator('[data-action="overwrite"]'));
  assert.equal((await saved("wa2.save.0")).idx,line);
  await press(X);await choose(button("备注"),right);
  await find(".save-edit input").waitFor();
  await press(B);
  await gone(".save-edit");
  await press(X);await choose(button("删除"),right);await choose(button("确认删除"),right);
  assert.equal(await saved("wa2.save.0"),null);
  await tab(RB,"快速");await tab(RB,"自动与备份");await tab(RB,"最近删除");await choose(find(".primary").first());
  assert.equal((await saved("wa2.save.0")).idx,line);
  await press(B);
  await gone(".save-library");
  await choose(button("读档",menu),right);
  await choose(row.locator('[data-action="load"]'));await choose(button("确认载入"),right);
  await gone(".reading-menu");
  await find(".dialogue.revealed").waitFor();
  assert.equal(await cursor(),line);
  await press(View);
  const guide = find(".controls-guide[open]");
  await guide.waitFor();
  await press(down);
  const bindings = await guide.innerText();
  for (const text of ["LB / RB", "按住跳过", "LT / RT", "重播语音", "切换标签页", "调节滑块"]) assert(bindings.includes(text));
  await press(B);
  await gone(".controls-guide[open]");
  await press(Start);
  await go(button("退出全屏",menu).or(button("全屏",menu)));await choose(button("回到标题",menu),right);
  await choose(button("回想"));
  await tab(RB,"背景鉴赏");
  await choose(find(".album-grid button").first());
  const photo = find(".album-photo img");
  const src = await photo.getAttribute("src");
  for (const key of [right,LT,RT,left]) {
    await press(key);
    assert.equal((await photo.getAttribute("src"))===src,key===LT || key===left);
  }
  await press(B);
  assert(await focused(find(".album-grid button").first()));
  await tab(RB,"音乐");
  await choose(find(".album-music button").first());
  await find(".album-music [aria-pressed=true]").waitFor();
  assert(await focused(button("暂停")));
  await choose(button("上一首"),left);
  await choose(button("暂停"),right);
  await find(".album-music [aria-pressed=true]").getByText("已暂停").waitFor();
  await press(A);
  await choose(button("下一首"),right);
  assert.equal(await find(".album-music button").first().getAttribute("aria-pressed"),"true");
  await tab(RB,"影片");
  await choose(button("游戏开场"));
  await find(".album-overlay video").waitFor();
  await press(B);
  assert(await focused(button("游戏开场")));
  await tab(RB,"追加");
  await tab(RB,"场景回放");
  await tab(RB,"场景回放");
  await press(B);
  await gone(".album-overlay");
  assert(await focused(button("回想")));
  await press(left);await choose(button("手册"),left);
  const sections = find('select[aria-label="手册目录"]');
  await sections.waitFor();
  await press(RB);
  assert.equal(await sections.inputValue(),"spec");
  await press(LB);
  assert.equal(await sections.inputValue(),"first");
  await press(B);
  await gone(".manual-panel");
  assert.deepEqual(errors,[]);
  console.log("Controller-only journey passed: startup, story, skip guards, voice, history, settings, saves, guide and gallery");
} finally {
  await browser.close();
  await server?.close();
}
