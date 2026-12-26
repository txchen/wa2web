import { expect, test, vi, afterEach } from "vite-plus/test";
import { categorizeAsset } from "../tools/build_dist_pack";
import { packIntoChunks } from "../tools/pack/chunker";
import { dialogue, RevealClock } from "../src/core/text";
import { AudioManager } from "../src/output/audio/audio";
import { attachVideoSource, selectMovieVariants, supportsAv1 } from "../src/output/video/hls";
import { session } from "./helpers/headlessHarness";

afterEach(() => vi.unstubAllGlobals());

test("title, system and prologue stay in deterministic 4 MiB chunks, separate from bulk and gzip", () => {
  const items = [
    "assets/sys/menu.png",
    "assets/bgs/root/T0010.png",
    "assets/bgs/root/sys_00000.png",
    "assets/audio/bgm/ic/bgm00012.ogg",
    "assets/audio/voice/root/v12345.ogg",
    "assets/bgs/root/v123456.png",
    "data/script.json",
  ].map((relPath, i) => ({
    ...categorizeAsset(relPath),
    relPath,
    dedupKey: relPath,
    mime: "application/octet-stream",
    bytes: new Uint8Array((i < 4 ? 2 : i === 6 ? 0.01 : 5) * 1024 * 1024).fill(i),
  }));
  const options = { profile: "test", chunkSizeBytes: 20 * 1024 * 1024, dedupByHash: true };
  const packed = packIntoChunks(items, options);
  expect(packed.summaries.map((c) => c.group)).toEqual(["boot", "boot", "boot", "media", "volatile"]);
  expect(packed.index.chunkSizes.slice(0, 4)).toEqual([4, 2, 2, 10].map((m) => m * 1024 * 1024));
  expect(packed.gzip.entries).toBe(1);
  expect(packIntoChunks(items.reverse(), options).index).toEqual(packed.index);
});

test("PCM hits refresh both pools and oversize lines bypass the voice budget", async () => {
  const manager = new AudioManager();
  const calls: string[] = [];
  const audio = manager as unknown as {
    decode: (url: string) => Promise<AudioBuffer>;
    buffer: (url: string, signal: AbortSignal) => Promise<AudioBuffer>;
  };
  audio.decode = async (url) => {
    calls.push(url);
    const mib = url.includes("long") ? 13 : url.includes("voice") ? 6 : 16;
    return { numberOfChannels: 1, length: (mib * 1024 * 1024) / 4 } as AudioBuffer;
  };
  const get = (name: string) => audio.buffer("assets/audio/" + name, new AbortController().signal);
  for (const name of [
    "bgm/a",
    "se/b",
    "bgm/a",
    "se/c",
    "voice/a",
    "voice/b",
    "voice/a",
    "voice/c",
    "voice/long",
    "voice/a",
    "bgm/a",
  ])
    await get(name);
  expect(calls).toHaveLength(7);
  expect(manager.state()).toMatchObject({ cacheBytes: 44 * 1024 * 1024, voiceCacheBytes: 12 * 1024 * 1024 });
  await get("voice/b");
  await get("se/b");
  expect(calls.slice(7)).toEqual(["assets/audio/voice/b", "assets/audio/se/b"]);
});

async function auto(scene: string, voicePlaying: (url?: string) => boolean) {
  const game = session({ voicePlaying }, { autoDelay: 500 });
  game.dispatch({ type: "reducedMotion", enabled: true });
  await game.start(scene);
  game.dispatch({ type: "toggleAuto" });
  return game;
}

test("Auto waits for the current voice then gives the full configured pause", async () => {
  let playing = true;
  const game = await auto("1002", (url) => playing && url?.endsWith("v00000.ogg") === true);
  game.tick(3170);
  expect(game.log).toHaveLength(1);
  playing = false;
  game.tick(499);
  expect(game.log).toHaveLength(1);
  game.tick(1);
  expect(game.log).toHaveLength(2);
});

test("mute and unvoiced lines keep cadence, panels and deliberate input cancel the wait", async () => {
  const muted = await auto("1002", () => false);
  muted.tick(500);
  expect(muted.log).toHaveLength(2);
  const silent = await auto("5000", () => true);
  expect(silent.sound.voice0).toBeUndefined();
  silent.tick(500);
  expect(silent.log).toHaveLength(2);
  const game = await auto("1002", () => true);
  game.dispatch({ type: "openPanel", panel: "history" });
  game.tick(5000);
  expect(game.log).toHaveLength(1);
  game.dispatch({ type: "closePanel" });
  game.dispatch({ type: "toggleAuto" });
  expect(game.auto).toBe(false);
  game.dispatch({ type: "advance" });
  expect(game.log).toHaveLength(2);
});

test("ruby consumes base glyph time and preserves source offsets and following waits", () => {
  const { text, beats, runs } = dialogue("前<R東京|とうきょう><W60>後");
  const clock = new RevealClock(beats, runs);
  const first = clock.tick(0, 2, 1);
  expect(first).toBe(2);
  const end = clock.tick(first, 1, 1);
  expect(end).toBe(text.indexOf("後"));
  expect(clock.tick(end, 1, 1)).toBe(end);
  expect(clock.tick(end, 1, 1)).toBe(text.length);
});

test("unsupported AV1 attaches no source, uses an alternate when available and respects either probe", () => {
  const video = { src: "", canPlayType: vi.fn(() => "") } as unknown as HTMLVideoElement;
  const src = "assets/movies/mv010/index.m3u8";
  vi.stubGlobal("MediaSource", { isTypeSupported: () => false });
  const handle = attachVideoSource(video, src);
  expect(handle.unsupported).toBe(true);
  handle.reload();
  expect(video.src).toBe("");
  const movies = { ic010: src, ic011: "assets/movies/mv011.mp4", "100": src, "101": src };
  selectMovieVariants(movies, video);
  expect(movies.ic010).toBe(movies.ic011);
  expect(movies["100"]).toBe(src);
  video.canPlayType = (type) => (type.includes("av01") ? "maybe" : "");
  expect(supportsAv1(video)).toBe(true);
  video.canPlayType = () => "";
  vi.stubGlobal("MediaSource", { isTypeSupported: (type: string) => type.includes("av01") });
  expect(supportsAv1(video)).toBe(true);
});
