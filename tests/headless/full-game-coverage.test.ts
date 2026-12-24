import { readdirSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "vite-plus/test";
import { extraSeries } from "../../src/core/extras";
import { collectReachableAssets } from "../../tools/pack/reachability";
import { advance, loadScene, manifest, Observations } from "../helpers/headlessHarness";
import { planRoutes } from "../helpers/routePlan";

// scene/PC -> plate, music, voice, speaker, dialogue. Include the first voiced
// plates of CG sequences as well as the chapter openings, splits and finales.
const milestones = {
  "1001/12": ["b106010", null, null, null, "「啊…」"],
  "1001/15": ["b106010", "ic/bgm00012", null, null, "终于，还是下起来了。"],
  "1002/16": ["b100401", "ic/bgm00004", "ic/v00000", "武也", "「等、等等啊！\n连你也要走吗！？」"],
  "1012_030/901": ["v101700", "ic/bgm00028", "ic/v06901", "和纱", "「啊…」"],
  "2001/1461": ["v200001", "root/bgm00028", "root/v00392", "雪菜", "「………啊」"],
  "2301/68": ["b203203", "root/bgm00007", "root/v10154", "小春", "「为什么你会在这里啊？」"],
  "2401/17": ["b207403", "root/bgm00020", "root/v14837", "春希", "「呃！？」"],
  "2501/233": [
    "v211300",
    "root/bgm00028",
    "root/v19362",
    "麻理",
    "「怎么样北原？这下子就看起来像样子了吧？」",
  ],
  "2031/1879": ["v200800", "root/bgm00075", "root/v08992", "春希", "「嗯…嗯唔…唔」"],
  "3001/47": ["b204030", "root/bgm00010", "root/v23147", "春希", "「呼…」"],
  "3014_2/12": ["b206500", "root/bgm00012", "root/v27445", "曜子", "「和纱…时间已经」"],
  "3904/644": ["v210200", "root/bgm00014", "root/v36594", "和纱", "「啊…」"],
  "3211/15": ["b106200", "root/bgm00004", "root/v35450", "？？？", "「诶…没有了吗？」"],
  "3909/354": ["v211100", "root/bgm00065", "root/v38671", "雪菜", "「………啊」"],
};
const clip = (url?: string) => url?.replace(/^assets\/audio\/\w+\/|\.ogg$/g, "") ?? null;

const endings = {
  "2025": [20, "CC NORMAL END"],
  "2322": [22, "小春线 END"],
  "2412": [23, "千晶 TRUE END"],
  "2413": [24, "千晶 NORMAL END"],
  "2517": [25, "麻理线 END"],
  "3024": [30, "终章 NORMAL END"],
  "3111": [31, "和纱 TRUE END"],
  "3211": [33, "雪菜 TRUE END"],
  "3909": [32, "终章 · 浮气 END"],
  "5004": [10, "END"],
  "5104": [11, "END"],
} as const;

test("all chapter entries, choice branches, repeat gates, extras and assets", async () => {
  const out = new Observations();
  const goals = new Set<string>();
  const { choices, locked } = out;
  const snapshots: Record<string, unknown> = {};
  const handoffs = new Set<string>();
  const bypassed = new Set<string>();

  async function sweep(entry: string, flags: number[]) {
    const paths = planRoutes(entry, flags, goals);
    const game = out.create(flags, (pc, game) => {
      const scene = game.runner!.scene;
      if (flags.includes(5) && (scene === "2024" || scene === "2503")) bypassed.add(scene);
      if (pc in milestones)
        snapshots[pc] = [
          game.runner!.bgStems?.[0],
          clip(game.sound.bgm?.url),
          clip(game.sound.voice0?.url),
          game.line!.speaker,
          game.line!.text,
        ];
    });
    await game.start(entry);
    if (entry === "3001") expect(!!game.runner!.route.preview).toBe(!flags.includes(21));
    async function play(path: string) {
      paths.delete(path);
      let remaining = 50_000;
      while (!game.choices.length && !game.endCard) {
        const r = game.runner!;
        if (!remaining--) throw new Error(`Loop at ${r.scene}/${r.idx}, picks=${path}`);
        if (r.scene[0] !== entry[0]) {
          // IC and Setsuna CC transfer straight into the next chapter, not an end card.
          const [next, flag] = entry.startsWith("1") ? ["2001", 0] : ["3001", 21];
          expect(r.scene).toBe(next);
          expect(r.route.flags).toContain(flag);
          handoffs.add(r.scene);
          return;
        }
        // This sweep consumes the transcript as a stream. Don't repack 12 rewind
        // snapshots into every autosave; mechanics tests retain the entire log.
        game.log.length = 0;
        advance(game);
      }
      const r = game.runner!;
      if (game.endCard) {
        const [flag, card] = endings[r.scene as keyof typeof endings];
        expect(game.endCard).toBe(card);
        expect(r.route.flags).toContain(flag);
        const before = out.exits;
        game.tick(1799);
        expect(out.exits).toBe(before);
        game.tick(1);
        expect(out.exits).toBe(before + 1);
        return;
      }
      const pc = `${r.scene}/${r.idx}`;
      if (pc === "2003/460")
        expect(game.choices.map((c) => c.value)).toEqual(flags.includes(1) ? [1, 2] : [2]);
      if (flags.includes(5)) expect(["2024", "2503"]).not.toContain(r.scene);
      const save = game.captureSave()!;
      for (const { value } of game.choices) {
        if (!paths.has(path + value)) continue;
        game.dispatch({ type: "choose", value });
        await play(path + value);
        await game.restoreSave(save);
      }
    }
    await play("");
    expect([...paths], `Unplayed paths from ${entry}`).toEqual([]);
  }

  const repeat = [0, 1, 3, 4, 5, 21];
  await sweep("1001", []);
  expect(out.flags.has(0)).toBe(true);
  expect(out.flags.has(1)).toBe(false);
  await sweep("2001", [0]);
  await sweep("3001", [0, 3, 21]);
  // Title also allows direct CC and a non-persisting Coda preview before a clear.
  await sweep("2001", []);
  await sweep("3001", []);
  await sweep("1001", repeat);
  await sweep("2001", repeat);
  await sweep("3001", repeat);
  for (const { chapters } of extraSeries) for (const { scene } of chapters) await sweep(scene, []);

  expect(bypassed).toEqual(new Set(["2024", "2503"]));
  expect(handoffs).toEqual(new Set(["2001", "3001"]));
  expect([...out.endings.keys()].sort()).toEqual(Object.keys(endings).sort());
  for (const flag of [0, 1, 3, 4, 5, 10, 11, 20, 21, 22, 23, 24, 25, 30, 31, 32, 33])
    expect(out.flags).toContain(flag);
  expect(snapshots).toEqual(milestones);
  expect(out.movies.get("1001/4")).toBe("assets/movies/mv010.mp4");
  expect(out.movies.get("1013/915")).toBe("assets/movies/MV090.mp4");
  expect(out.movies.get("2033/280")).toBe("assets/movies/mv200.mp4");
  expect(out.movies.get("3110/561")).toBe("assets/movies/mv220.mp4");
  expect(out.movies.size).toBe(15);

  // The sole SCall to 1012_030_2 enters label 10 and returns before label 0.
  // Exercise its standalone section separately, without crediting it to a route.
  const routeLines = out.lines.size,
    routeParagraphs = out.paragraphs.size;
  expect([routeLines, routeParagraphs]).toEqual([70811, 74382]);
  await sweep("1012_030_2", []);
  const ids = readdirSync("public/data/scenario").map((name) => name.replace(/\.json$/, ""));
  expect(ids.sort()).toEqual([...manifest.scripts.root].sort());
  expect(ids).toHaveLength(187);
  expect(ids.filter((id) => !out.scenes.has(id))).toEqual(["9999", "LF3", "catch", "catch2", "catch3"]);
  const missing: string[] = [],
    gates: string[] = [],
    cards: string[] = [];
  for (const id of ids) {
    const { ops, interludes } = loadScene(id).program;
    if (!out.scenes.has(id)) expect(ops).toEqual([{ t: "end" }]);
    for (const [idx, card] of Object.entries(interludes ?? {})) cards.push(`${card.script}:${id}/${idx}`);
    for (const [idx, op] of ops.entries()) {
      const pc = `${id}/${idx}`;
      if (op.t === "line" && !out.lines.has(pc)) missing.push(pc);
      if (op.t === "movie" && !out.movies.has(pc)) missing.push(pc);
      if (op.t !== "choice") continue;
      expect(choices.has(pc), pc).toBe(true);
      op.options.forEach(({ flag, lock }, i) => {
        const key = `${pc}/${i + 1}`;
        if (flag !== 99 || lock !== 0) gates.push(key);
        if (!out.branches.has(key)) missing.push(key);
      });
    }
  }
  // Two literal lock=1 placeholders; every other gate must be seen both ways.
  expect(missing).toEqual(["2024/160/1", "2503/198/1"]);
  expect(locked).toEqual(new Set(gates));
  expect(gates.filter((key) => key.startsWith("2"))).toHaveLength(9); // 8 lock expressions + persistent flag 1
  expect(gates.filter((key) => key.startsWith("3"))).toHaveLength(3);
  expect([...choices].filter((key) => key.startsWith("2"))).toHaveLength(17);
  expect([...choices].filter((key) => key.startsWith("3"))).toHaveLength(15);
  expect(out.branches.size).toBe(63);
  expect(out.assets.bg).toContain("assets/bgs/root/v210300.png");
  expect(out.assets.bg).toContain("assets/bgs/root/v210301.png");
  expect(out.interludes).toEqual(new Set(cards));
  expect(out.visuals).toEqual(
    new Set(["ADV", "novel", "calendar", "camera", "lighting", "weather", "overlay"]),
  );
  expect(out.audio).toEqual(new Set(["one-shot", "channel"]));
  expect([out.lines.size, out.paragraphs.size, out.speakers.size]).toEqual([71135, 74706, 230]);
  const counts = Object.fromEntries(Object.entries(out.assets).map(([key, files]) => [key, files.size]));
  expect(counts).toEqual({ bg: 784, spr: 1372, bgm: 128, se: 816, voice: 45777, movie: 15 });
  const total = Object.values(counts).reduce((sum, n) => sum + n, 0);

  // Cross-check the dist-pack reachability pruner against all 48,892 runtime-observed assets.
  const reach = collectReachableAssets(resolve("."), resolve("public"), manifest, { drop480p: true });
  const missingObserved: string[] = [];
  for (const set of Object.values(out.assets)) {
    for (const url of set) {
      const rel = decodeURIComponent(url);
      if (!reach.reachable.has(rel)) missingObserved.push(rel);
    }
  }
  expect(missingObserved).toEqual([]);

  console.log(
    `${out.scenes.size}/${ids.length} scenes + ${out.interludes.size} interludes; ` +
      `${routeLines} route lines (${routeParagraphs} paragraphs), ${out.lines.size} incl. standalone ` +
      `(${out.paragraphs.size} paragraphs, ${out.speakers.size} speakers); ${choices.size} choices, ` +
      `${out.branches.size} branches; ${out.endings.size} endings [${[...out.endings.keys()].sort()}] + ` +
      `2 handoffs; ${total} assets`,
    counts,
  );
}, 20_000);
