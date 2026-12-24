import assert from "node:assert/strict";
import { defaultInputs } from "../src/core/inputPrefs.ts";
import { gamepadAction, padSampler, supportsPad } from "../src/input/gamepad.ts";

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
assert.equal(action("up", {}, {...defaultInputs, enabled:false}).type, "previousPage");
assert.equal(action("down", {}, {...defaultInputs, swipe:{...defaultInputs.swipe, down:"advance"}}).type, "advance");
const choices = [{value:4}, {value:7}, {value:9}];
assert.deepEqual(action("confirm", {choices, selected:1}), {type:"choose", value:7});
for (const dir of ["left", "up", "right", "down"]) {
  const index = ["left", "up"].includes(dir) ? 2 : 1;
  assert.deepEqual(action(dir, {choices}), {type:"highlight", index, focus:true});
}
console.log("Gamepad mapping, rest/chord guards, hysteresis, repeat timing and semantic actions passed");
