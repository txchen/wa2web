import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { GameSession } from "../src/core/session.ts";

const read=path=>readFileSync(`public/data/${path}`,"utf8");
const manifest=JSON.parse(read("manifest.json"));
const loadScene=id=>({id,txt:read(`scripts/root/${id}.txt`),program:JSON.parse(read(`scenario/${id}.json`))});
const create=(ports={},settings={})=>new GameSession(
  {manifest,loadScene,flags:()=>[1],now:()=>"2026-01-01T00:00:00.000Z",...ports},
  {textSpeed:24,timedDialogue:true,skipUnread:true,autoDelay:1400,...settings});

// No renderer, media player, wall-clock timers, or browser storage.
let changes=0;
const game=create({changed:()=>changes++});
const send=type=>game.dispatch({type});
await game.start("1001");
assert.equal(game.getSnapshot().wait.step.plate,true);
game.tick(17);
game.tick(1999);
assert.equal(game.getSnapshot().movie,null);
game.tick(1);
assert.equal(game.getSnapshot().movie[0],manifest.movies.ic010);
send("movieEnded");
game.tick(3100);
const opening=game.getSnapshot();
assert.equal(opening.line.text,"「啊…」");
assert.ok(opening.reveal>0 && opening.reveal<opening.line.textLen);
assert.equal(opening.stage.bgStems[0],"b106010");
assert.match(opening.sound.se1.url,/se00569\.ogg$/);
const beforeReveal=changes;
send("advance"); // reveal, not the next line
assert.equal(changes,beforeReveal+1);
assert.equal(game.getSnapshot().reveal,opening.line.textLen);
send("advance");
assert.equal(game.getSnapshot().line.text,"终于，还是下起来了。");
assert.ok(game.getSnapshot().sound.bgm);
assert.equal(opening.sound.bgm,undefined,"snapshots do not alias live channels");

// A reduced-motion reader skips visual waits, but the same cadence,
// voice state, history and script branches as an animated one.
game.dispatch({type:"reducedMotion",enabled:true});
await game.start("2003");
const first=game.getSnapshot();
assert.equal(first.line.speaker,"小春");
assert.equal(first.stage.bgStems[0],"b100700");
assert.ok(first.sound.voice0);
send("toggleAuto");
game.tick(1399);
assert.equal(game.getSnapshot().idx,first.idx);
game.dispatch({type:"openPanel",panel:"history"});
game.tick(3000);
send("closePanel");
game.tick(1399);
assert.equal(game.getSnapshot().idx,first.idx);
game.tick(1);
const second=game.getSnapshot();
assert.notEqual(second.line.text,first.line.text);
assert.notEqual(second.sound.voice0.url,first.sound.voice0.url);
assert.equal(second.history.length,2);
game.dispatch({type:"openPanel",panel:"menu"});
const modal=game.getSnapshot();
for (const type of ["previousPage","replayVoice","toggleHide","toggleAuto","toggleSkip"]) {
  send(type);
  assert.deepEqual(game.getSnapshot(),modal,`modal blocked ${type}`);
}
send("closePanel");
send("toggleSkip");
game.tick(159);
assert.equal(game.getSnapshot().idx,second.idx);
game.tick(1);
send("toggleSkip");
game.tick(2000);
assert.equal(game.getSnapshot().history.length,3);
send("toggleSkip");
game.tick(160*150);
const prompt=game.getSnapshot();
assert.equal(prompt.skip,false);
assert.deepEqual(prompt.choices.map(c=>c.value),[1,2]);
game.dispatch({type:"openPanel",panel:"history"});
game.dispatch({type:"highlight",index:1,focus:true});
assert.equal(game.getSnapshot().selected,0);
send("closePanel");
const choice=prompt.choices[1];
game.dispatch({type:"choose",value:choice.value});
const branch=game.getSnapshot();
assert.equal(branch.route.g[14],2);
assert.equal(branch.route.g[9],1);
assert.equal(branch.line.speaker,"千晶");
assert.equal(branch.history.at(-2).text,"▶ "+choice.text);
assert.equal(branch.history.at(-1).voice,branch.sound.voice0.url);

const save=game.captureSave();
const fresh=create();
fresh.dispatch({type:"reducedMotion",enabled:true});
await fresh.restoreSave(save);
assert.deepEqual(fresh.captureSave(),save);
assert.deepEqual(fresh.getSnapshot(),branch);
// The restored choice receipt must be rewindable, not just visible text.
fresh.dispatch({type:"rewind",index:branch.history.length-2});
assert.deepEqual(fresh.getSnapshot().choices,prompt.choices);
assert.deepEqual(fresh.getSnapshot().history,prompt.history);
assert.deepEqual(fresh.captureSave(),prompt.save);
fresh.dispatch({type:"choose",value:1});
assert.notEqual(fresh.getSnapshot().idx,branch.idx);

// A reload replays the recorded pick once, without creating a new journey node.
const trail={id:"pending",value:choice.value};
let cleared=0;
const replay=create({clearChoice:()=>cleared++,noteSelection:()=>assert.fail("duplicate selection")});
await replay.start("2003",prompt.save,trail);
assert.ok(replay.wait);
assert.deepEqual(replay.getSnapshot().route.trail,trail);
assert.equal(replay.getSnapshot().history.at(-1).text,"▶ "+choice.text);
assert.equal(cleared,0);
replay.dispatch({type:"openPanel",panel:"menu"});
await replay.start("1001"); // still in opening waits, no new autosave yet
assert.equal(cleared,1);
assert.equal(replay.getSnapshot().panel,null);
assert.equal(replay.getSnapshot().save,null);
replay.tick(2100);
assert.equal(cleared,1);
replay.dispatch({type:"reducedMotion",enabled:true});
await replay.start("2003",prompt.save,trail);
assert.equal(replay.getSnapshot().idx,branch.idx);
assert.equal(cleared,2,"replayed receipt retired at the next stop");

// A late script response must not replace the newer scene or its stop.
const late=Promise.withResolvers();
const racing=create({loadScene:id=>id==="1001" ? late.promise : loadScene(id)});
const stale=racing.start("1001");
await racing.start("2003",prompt.save);
const latest=racing.getSnapshot();
late.resolve(loadScene("1001"));
await stale;
assert.deepEqual(racing.getSnapshot(),latest);

// Small programs isolate frame boundaries without depending on scene pacing.
const line={t:"line",token:1}, movie={t:"movie",id:1};
const scene=(id,ops,visuals)=>({id,txt:",dialogue",program:{entry:{0:0},ops,visuals}});
for (const mode of [{type:"reducedMotion",enabled:true},{type:"toggleSkip"}]) {
  const camera=create({loadScene:id=>scene(id,[line],{0:[{ev:"pan",x:120,y:60,frames:120}]})});
  await camera.start("1001");
  assert.ok(camera.captureSave().camera.pan);
  camera.dispatch(mode);
  camera.tick(1);
  const settled={x:120,y:60,zoom:1};
  assert.deepEqual(camera.getSnapshot().stage.camera,settled,mode.type);
  assert.deepEqual(camera.captureSave().camera,settled,mode.type);
}

// The music clock runs in menus. Only the time after its absolute deadline
// counts towards the next (relative) 100 ms wait, even if already overdue.
for (const paused of [975,1100]) {
  const sync=create({loadScene:id=>scene(id,[line],{0:[
    {ev:"clock"},{ev:"sync",ms:1000},{ev:"timedWait",frames:6},
  ]})});
  await sync.start("1001");
  sync.dispatch({type:"openPanel",panel:"menu"});
  sync.tick(paused);
  sync.dispatch({type:"closePanel"});
  sync.tick(Math.max(0,1000-paused)+99);
  assert.equal(sync.getSnapshot().wait.elapsed,99);
  sync.tick(1);
  assert.equal(sync.getSnapshot().line.text,"dialogue");
}

// Skipping a wait consumes no virtual time. The movie is bypassed before
// the goto, and its handoff must be released without a movie autosave.
let exits=0;
const cancelledAt=[];
const chapters=create({
  loadScene:id=>scene(id,id==="1001" ? [
    {t:"effect",rec:{ev:"wait",frames:60}},movie,{t:"goto",scene:"2413",label:0},
  ] : [line,{t:"end"}]),
  cancelMovieHandoff:()=>cancelledAt.push(chapters.runner.idx),
  exit:()=>exits++,
});
await chapters.start("1001");
chapters.dispatch({type:"toggleSkip"});
chapters.tick(159);
assert.equal(cancelledAt[0],1,"released at skipped movie");
assert.equal(chapters.getSnapshot().scene,"2413");
assert.ok(chapters.getSnapshot().line);
chapters.tick(1);
assert.equal(chapters.getSnapshot().endCard,"千晶 NORMAL END");
chapters.tick(1799);
assert.equal(exits,0);
chapters.tick(1);
assert.equal(exits,1);

const protectedGame=create({loadScene:id=>scene(id,[line,line,movie])},{skipUnread:false});
protectedGame.dispatch({type:"reducedMotion",enabled:true});
await protectedGame.start("1001");
protectedGame.dispatch({type:"advance"});
protectedGame.dispatch({type:"rewind",index:0});
protectedGame.dispatch({type:"toggleSkip"});
assert.equal(protectedGame.skip,true);
protectedGame.tick(160);
assert.equal(protectedGame.getSnapshot().idx,1);
assert.equal(protectedGame.skip,false,"stop at first unread line");
const beforeMovie=protectedGame.captureSave();
protectedGame.dispatch({type:"advance"});
await protectedGame.restoreSave(beforeMovie);
protectedGame.dispatch({type:"toggleSkip"});
assert.equal(protectedGame.skip,true);
protectedGame.tick(160);
assert.equal(protectedGame.skip,false,"stop at movie even after read dialogue");
assert.ok(protectedGame.getSnapshot().movie);
console.log("Headless session: timing, camera, panels, skip protection, handoffs, replay, rewind and saves passed");
