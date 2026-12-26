import { expect, test } from "vite-plus/test";
import { completion } from "../../src/core/endings";
import { newRoute } from "../../src/core/flow";
import { session } from "../helpers/headlessHarness";

test("fresh profile exposes only numbered placeholders and chapter counts", () => {
  const fresh = completion([]);
  expect(fresh.count).toBe(0);
  expect(fresh.items.map((item) => item.title)).toEqual(
    Array.from({ length: 11 }, (_, i) => "未达成 · 结局 #" + (i + 1)),
  );
  expect(fresh.chapters.map((c) => [c.name, c.total])).toEqual([
    ["IC", 0],
    ["CC", 5],
    ["Coda", 4],
    ["追加短篇", 2],
  ]);
  expect(fresh.chapters[2].preview).toBe(true);
});

test("restored flags keep all endings, without counting either handoff", () => {
  expect(completion([0, 21]).count).toBe(0);
  const restored = completion([0, 21, 20, 22, 23, 24, 25, 30, 31, 32, 33, 10, 11, 11]);
  expect(restored.count).toBe(11);
  expect(restored.chapters.every((c) => c.cleared && !c.preview)).toBe(true);
  expect(restored.items.every((item) => !item.decision && !item.title.includes("未达成"))).toBe(true);
});

test("preview ending stays local and preserves existing unlocks", async () => {
  const profile = new Set([23, 10]);
  const game = session({
    flags: () => [...profile],
    unlock: (flags) => flags.forEach((f) => profile.add(f)),
    loadScene: (id) => ({
      id,
      txt: "",
      program: { entry: { 0: 0 }, ops: [{ t: "flag", key: 31, value: 1 }, { t: "end" }] },
    }),
  });
  await game.start("3111");
  expect(game.runner?.route.preview).toBe(true);
  expect(game.runner?.route.flags).toContain(31);
  expect(completion([...profile]).count).toBe(2);
  expect([...profile]).toEqual([23, 10]);
});

test("nearest witnessed answer wins over later unrelated or preview visits", () => {
  const node = (scene: string, token: number, value: number, preview = false) => ({
    save: { scene, cursor: { kind: "choice" as const, token }, route: { ...newRoute(), preview } },
    picked: [{ value }],
  });
  const early = node("2019", 1497, 2),
    late = node("2503", 129, 2);
  const nodes = [late, early, node("2019", 1497, 1), node("2503", 129, 2, true)];
  expect(completion([25], nodes).items.find((i) => i.reached)?.decision).toBe(late);
  expect(completion([25], nodes.slice(1)).items.find((i) => i.reached)?.decision).toBe(early);
  expect(completion([], nodes).items.every((i) => !i.decision)).toBe(true);
});
