import { expect, test } from "vite-plus/test";
import type { GameSession, SessionPorts } from "../../src/core/session";
import { gamepadAction, type Command } from "../../src/input/gamepad";
import { advance, manifest, session } from "../helpers/headlessHarness";

// Instant reveal keeps the virtual skip/auto cadence independent of text length.
async function reader(id: string, ports: Partial<SessionPorts> = {}) {
  const game = session(ports);
  game.dispatch({ type: "reducedMotion", enabled: true });
  await game.start(id);
  return game;
}
function press(game: GameSession, command: Command) {
  const action = gamepadAction(game, command);
  if (!action) throw new Error(`No reader action for ${command}`);
  game.dispatch(action);
}

test("protected skip consumes only read paragraphs; unrestricted skip passes the same boundary", async () => {
  const game = await reader("2003");
  press(game, "skip");
  expect(game.skip).toBe(false);
  press(game, "confirm");
  press(game, "confirm");
  const firstUnread = game.line;
  const history = [...game.log];
  game.dispatch({ type: "rewind", index: 0 });
  expect(game.log).toEqual(history.slice(0, 1));
  press(game, "skip");
  game.tick(319);
  expect(game.skip).toBe(true);
  expect(game.log).toEqual(history.slice(0, 2));
  game.tick(1);
  expect(game.skip).toBe(false);
  expect(game.line).toEqual(firstUnread);
  expect(game.log).toEqual(history);
  game.settings.skipUnread = true;
  press(game, "skip");
  game.tick(160);
  expect(game.skip).toBe(true);
  expect(game.line).not.toEqual(firstUnread);
  press(game, "cancel");
  expect(game.skip).toBe(false);
});

test("gamepad hide, reveal, voice replay and previous page preserve the transcript", async () => {
  const voices: string[] = [];
  const game = await reader("1002", {
    playback: {
      playVoice: (url) => voices.push(url),
      playBgm() {},
      playSe() {},
      playTogether() {},
      prepareSe() {},
      stop() {},
      level() {},
    },
  });
  const opening = game.getSnapshot();
  press(game, "hide");
  expect(game.hidden).toBe(true);
  expect(gamepadAction(game, "auto")).toBeUndefined();
  press(game, "confirm");
  expect(game.hidden).toBe(false);
  expect(game.line).toEqual(opening.line);
  press(game, "pageDown");
  expect(voices).toEqual(Array(2).fill("assets/audio/voice/ic/v00000.ogg"));
  press(game, "confirm");
  expect(game.log).toHaveLength(2);
  press(game, "pageUp");
  expect(game.log).toEqual(opening.history);
  expect(game.line).toEqual(opening.line);
  expect(game.sound).toEqual(opening.sound);
});

test("auto cadence stops at a choice; gamepad selects script values, including sparse locked rows", async () => {
  const game = await reader("2003", { flags: () => [0, 1] });
  const delay = game.settings.autoDelay;
  press(game, "auto");
  game.tick(delay - 1);
  expect(game.log).toHaveLength(1);
  game.tick(1);
  expect(game.log).toHaveLength(2);
  game.tick(150 * delay);
  expect(game.auto).toBe(false);
  expect(game.choices.map((c) => c.value)).toEqual([1, 2]);
  // Rewind restores the instant the prompt appeared, not time spent on it.
  const prompt = game.currentStop;
  press(game, "down");
  expect(game.selected).toBe(1);
  const selected = game.choices[1];
  press(game, "confirm");
  expect(game.runner!.route.g[14]).toBe(2);
  expect(game.line?.speaker).toBe("千晶");
  expect(game.log[game.log.length - 2].text).toBe(`▶ ${selected.text}`);
  press(game, "pageUp");
  expect(game.captureSave()).toEqual(prompt);

  const fresh = await reader("2003", { flags: () => [0] });
  fresh.settings.skipUnread = true;
  press(fresh, "skip");
  fresh.tick(160 * 150);
  expect(fresh.skip).toBe(false);
  expect(fresh.choices.map((c) => c.value)).toEqual([2]);
  fresh.dispatch({ type: "choose", value: 1 });
  expect(fresh.rows).toHaveLength(2);
  press(fresh, "confirm");
  expect(fresh.runner!.route.g[14]).toBe(2);
});

test("a movie blocks auto and protected skip; confirm finishes it and unrestricted skip bypasses it", async () => {
  const game = await reader("1013");
  let before;
  for (let i = 0; !game.movie && i < 300; i++) {
    before = game.currentStop;
    advance(game);
  }
  const movie = [manifest.movies.ic070];
  expect(game.movie).toEqual(movie);
  await game.restoreSave(before!);
  press(game, "skip");
  expect(game.skip).toBe(true);
  game.tick(160);
  expect(game.skip).toBe(false);
  expect(game.movie).toEqual(movie);
  await game.restoreSave(before!);
  press(game, "auto");
  game.tick(10 * game.settings.autoDelay);
  expect(game.movie).toEqual(movie);
  expect(game.line).toBeNull();
  press(game, "confirm");
  expect(game.movie).toBeNull();
  const next = game.line!;
  expect(next.text).not.toBe("");
  await game.restoreSave(before!);
  game.settings.skipUnread = true;
  press(game, "skip");
  game.tick(160);
  expect(game.movie).toBeNull();
  expect(game.line?.text).toBe(next.text);
  expect(game.skip).toBe(true);
});

test("fresh sessions restore real weather, cast, moving camera, sound, route and call stack", async () => {
  async function roundTrip(game: GameSession) {
    const save = game.captureSave()!;
    const fresh = session();
    await fresh.restoreSave(save);
    expect(fresh.captureSave()).toEqual(save);
    const { scene, idx, line, stage, sound, route, history } = game.getSnapshot();
    expect(fresh.getSnapshot()).toMatchObject({
      scene,
      idx,
      line,
      stage,
      sound,
      route,
      history: history.slice(-200),
    });
    return fresh;
  }
  const snow = await reader("1013");
  for (let i = 0; snow.runner!.idx !== 748 && i < 300; i++) advance(snow);
  expect(snow.runner!.weather?.enabled).toBe(true);
  expect(Object.keys(snow.runner!.sprites)).toHaveLength(1);
  expect(snow.sound.se0).toBeDefined();
  expect(snow.sound.bgm).toBeDefined();
  await roundTrip(snow);

  const game = await reader("3014", { flags: () => [0, 3, 21] });
  expect(game.runner!.camera.pan).toBeDefined();
  game.dispatch({ type: "reducedMotion", enabled: false });
  game.tick(500);
  await roundTrip(game);
  game.dispatch({ type: "reducedMotion", enabled: true });
  for (let i = 0; !game.choices.length && i < 250; i++) advance(game);
  game.dispatch({ type: "choose", value: 2 });
  for (let i = 0; !game.runner!.route.stack.length && i < 100; i++) advance(game);
  expect(game.runner!.route.g[25]).toBe(2);
  expect(game.runner!.route.stack).toEqual([{ scene: "3014", idx: 1162, pick: 2 }]);
  while (game.wait) advance(game);
  const fresh = await roundTrip(game);
  advance(game);
  advance(fresh);
  expect(fresh.line).toEqual(game.line);
});

test.each(["finish", "advance", "skip"])("reduced motion respects audio barriers until %s", async (mode) => {
  let busy = true;
  const game = await reader("2003", {
    loadScene: (id) => ({
      id,
      txt: ",done",
      program: {
        entry: { 0: 0 },
        ops: [
          { t: "effect", rec: { ev: "wait", frames: 60 } },
          { t: "effect", rec: { ev: "waitVoice", ch: 0 } },
          { t: "line", token: 1 },
        ],
        audioBefore: { 2: [{ ev: "waitSe", ch: 3 }] },
      },
    }),
    voiceBusy: (channel) => busy && channel === 0,
    effectBusy: (channel) => busy && channel === 3,
  });
  expect(game.wait?.step.channel).toBe(0);
  game.tick(500);
  expect(game.wait?.step.channel).toBe(0);
  if (mode === "skip") {
    game.settings.skipUnread = true;
    game.dispatch({ type: "toggleSkip" });
    game.tick(0);
  } else {
    const release = () => {
      if (mode === "advance") game.dispatch({ type: "advance" });
      else {
        busy = false;
        game.tick(0);
        busy = true;
      }
    };
    release();
    game.tick(500);
    expect(game.wait?.step.se).toBe(3);
    release();
  }
  expect(game.wait).toBeNull();
  expect(game.line?.text).toBe("done");
});
