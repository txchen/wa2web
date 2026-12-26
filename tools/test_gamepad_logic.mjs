import assert from "node:assert/strict";
import { inputPrefs,defaultInputs } from "../src/core/inputPrefs.ts";
import {gridMove,spatialMove} from "../src/input/spatial.ts";
import {pageStep} from "../src/output/ui/pagination.ts";
import { skipHold,gamepadAction, padSampler, supportsPad } from "../src/input/gamepad.ts";

const pad = (pressed = [], axes = [0, 0], mapping = "standard", count = 17) => ({
  mapping, connected: true, axes,
  buttons: Array.from({length: count}, (_, i) => ({ pressed: pressed.includes(i) })),
});
assert(supportsPad(pad()));
assert(supportsPad(pad([], [0, 0], "", 10)));
for (const p of [null, {...pad(), connected:false}, pad([], [0], ""), pad([], [0,0], "", 9), pad([], [], "xr-standard")])
  assert(!supportsPad(p));

const sample = padSampler();
const none = (p, now = 0) => assert.equal(sample(p, now), undefined);
none(pad([0]));
none(pad([0]), 5000);
none(pad([], [0, .45]));
none(pad([0]));
none(pad());
for (const [index, command] of ["confirm", "cancel", "log", "hide", "auto", "skip", "pageUp", "pageDown", "help", "menu"].entries()) {
  const p = pad([index], [0, 0], "", 10);
  assert.deepEqual(sample(p, 0), {command, repeat:false});
  none(p, 10000);
  none(pad());
}
none(pad([0, 13]));
none(pad([0]), 800);
none(pad());
none(pad([0], [.9, 0]));
none(pad([0]));
none(pad());
none(pad([], [.61, .55]));
for (const [i, command] of ["up", "down", "left", "right"].entries()) {
  const p = pad([12 + i]);
  assert.deepEqual(sample(p, 100), {command, repeat:false});
  none(p, 549);
  assert.deepEqual(sample(p, 550), {command, repeat:true});
  none(p, 649);
  assert.deepEqual(sample(p, 2000), {command, repeat:true});
  none(p, 2001);
  none(pad());
}
assert.equal(sample(pad([], [-.81, .7]), 0).command, "left");
none(pad([], [-.4, 0]), 140);
none(pad([], [-.8, 0]), 180);
assert.deepEqual(sample(pad([], [-.8, 0]), 500), {command:"left", repeat:true});
none(pad([], [.1, .31]));
assert.equal(sample(pad([], [.4, .9]), 700).command, "down");
none(pad([0])); // No intervening rest.

const reader = {line:{}, choices:[], selected:0};
const action = (command, patch, prefs = defaultInputs) => gamepadAction({...reader, ...patch}, command, prefs);
for (const [button, type] of Object.entries({confirm:"advance", hide:"toggleHide", auto:"toggleAuto",
  skip:"toggleSkip", pageUp:"previousPage", pageDown:"replayVoice"})) {
  assert.deepEqual(action(button), {type});
  assert.equal(action(button, {panel:"save"}), undefined);
  assert.equal(action(button, {loading:true}), undefined);
}
assert.deepEqual(action("cancel"), {type:"openPanel", panel:"menu"});
assert.deepEqual(action("log"), {type:"openPanel", panel:"history"});
for (const state of [{hidden:true}, {skip:true}, {auto:true}]) assert.equal(action("cancel", state).type, "advance");
for (const command of ["confirm", "cancel"]) assert.equal(action(command, {movie:["opening"]}).type, "movieEnded");
assert.equal(action("skip", {movie:["opening"]}), undefined);
assert.deepEqual(action("up"),{type:"openPanel",panel:"history"});
assert.equal(action("down"),undefined);
const choices = [{value:4}, {value:7}, {value:9}];
assert.deepEqual(action("confirm", {choices, selected:1}), {type:"choose", value:7});
for(const dir of ["left","right","up"])assert.equal(action(dir,{choices}),undefined)
assert.deepEqual(action("down",{choices}),{type:"highlight",index:1,focus:true})
assert.equal(action("down",{choices,selected:2}),undefined)
const {enabled,keys,swipe}=defaultInputs
assert.deepEqual(inputPrefs({enabled,keys,swipe}),defaultInputs)
assert.equal(inputPrefs({...defaultInputs,rightClick:"other"}),null)
assert.equal(inputPrefs({...defaultInputs,prompts:"other"}),null)
const {quickLoad,quickSave,...old}=keys
const legacy=inputPrefs({enabled,swipe,keys:{...old,log:quickLoad,hide:quickSave}})
assert.equal(legacy.rightClick,"hide");assert.equal(legacy.keys.log,"l");assert.notEqual(legacy.keys.quickSave,"q")
const hold=skipHold(), state={...reader,skip:false}, toggle=()=>state.skip=!state.skip
hold.start(0,state,toggle);assert(state.skip)
hold.release(state,toggle,1);assert(state.skip)
hold.release(state,toggle,0);assert(!state.skip)
state.skip=true;hold.start("ctrl",state,toggle);hold.release(state,toggle);assert(state.skip)
state.skip=false;hold.start("ctrl",state,()=>{});assert.equal(hold.owner,undefined)
hold.start("ctrl",state,toggle);state.skip=false;hold.release(state,toggle);assert(!state.skip)
for(const columns of [4,3,2,1]){
 const cells=Array.from({length:columns*2+1},(_,i)=>({left:i%columns*100,top:Math.floor(i/columns)*80,width:90,height:60}))
 const items=[...cells].reverse()
 const last=cells[columns-1]
 assert.equal(gridMove(items,last,"right"),undefined)
 assert.equal(gridMove(items,last,"down"),cells[columns*2-1])
 assert.equal(gridMove(items,items[0],"up",last.left+45),cells[columns*2-1])
}
const row=[0,1,2].map(i=>({left:i*60,top:0,width:40,height:40,disabled:i===1}))
assert.equal(gridMove(row,row[0],"right"),row[2])
assert.equal(spatialMove(row,row[2],"down"),undefined)
const below={...row[0],top:90}
assert.equal(spatialMove([{...below,top:42,left:41},below],row[0],"down"),below)
assert.equal(pageStep(128,60,[]),120)
assert.equal(pageStep(128,60,[{top:10,bottom:50},{top:72,bottom:132}]),72)
console.log("Gamepad mapping, rest/chord guards, hysteresis, repeat timing and semantic actions passed");
