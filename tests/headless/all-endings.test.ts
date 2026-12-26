import { expect, test } from "vite-plus/test";
import { completion } from "../../src/core/endings";
import type { SaveBlob } from "../../src/core/save";
import { newRoute, type Route } from "../../src/core/flow";
import { Runner } from "../../src/core/runner";
import type { GameSession } from "../../src/core/session";
import { advance, loadScene, manifest, session } from "../helpers/headlessHarness";

const ENDINGS = {
  "2025": { flag: 20, title: "CC NORMAL END", label: "CC Normal" },
  "2322": { flag: 22, title: "小春线 END", label: "Koharu" },
  "2412": { flag: 23, title: "千晶 TRUE END", label: "Chiaki True" },
  "2413": { flag: 24, title: "千晶 NORMAL END", label: "Chiaki Normal" },
  "2517": { flag: 25, title: "麻理线 END", label: "Mari" },
  "3024": { flag: 30, title: "终章 NORMAL END", label: "Coda Normal" },
  "3111": { flag: 31, title: "和纱 TRUE END", label: "Kazusa True" },
  "3211": { flag: 33, title: "雪菜 TRUE END", label: "Setsuna True" },
  "3909": { flag: 32, title: "终章 · 浮气 END", label: "Coda Uwaki" },
  "5004": { flag: 10, title: "END", label: "Kazusa Novel" },
  "5104": { flag: 11, title: "END", label: "Setsuna Novel" },
} as const;

type EndingId = keyof typeof ENDINGS;

const HANDOFFS = {
  "2001": { from: "1", flag: 0, label: "IC -> CC" },
  "3001": { from: "2", flag: 21, label: "CC Setsuna -> Coda" },
} as const;

type HandoffId = keyof typeof HANDOFFS;

const VALID_SCENES = new Set(manifest.scripts.root);

const straightLineNext = new Map<string, { tokens: string[]; next: number[] }>();
function sceneFastIndex(id: string) {
  let cached = straightLineNext.get(id);
  if (!cached) {
    const {
      txt,
      program: { ops },
    } = loadScene(id);
    const next: number[] = [];
    let stop = ops.length;
    for (let i = ops.length - 1; i >= 0; i--) {
      next[i] = stop;
      if (!["line", "speaker", "effect", "filter"].includes(ops[i].t)) stop = i;
    }
    cached = { tokens: txt.split(","), next };
    straightLineNext.set(id, cached);
  }
  return cached;
}

interface ChoiceWitness {
  entry: string;
  flags: number[];
  picks: number[];
}

interface RegimeResult {
  choiceStates: number;
  forks: number;
  terminals: number;
  choiceEdges: Set<string>;
  endings: Map<EndingId, { count: number; sample: ChoiceWitness }>;
  handoffs: Map<HandoffId, { count: number; sample: ChoiceWitness }>;
}

function decisionKey(scene: string, idx: number, route: Route): string {
  const sortedFlags = [...route.flags].sort((a, b) => a - b);
  return JSON.stringify([scene, idx, route.g, route.pick, sortedFlags, route.stack, Boolean(route.preview)]);
}

/**
 * Exhaustively traverse every reachable choice fork from every reachable decision state
 * (memoized strictly on full decision-point state `(scene, idx, route)` so equivalent states
 * never blow up while every reachable branch is proven to terminate cleanly).
 */
function exploreExhaustive(entry: string, flags: number[]): RegimeResult {
  const visitedChoiceStates = new Set<string>();
  const activeStates = new Set<string>();
  const choiceEdges = new Set<string>();
  const endings = new Map<EndingId, { count: number; sample: ChoiceWitness }>();
  const handoffs = new Map<HandoffId, { count: number; sample: ChoiceWitness }>();
  let forks = 0;
  let terminals = 0;

  function recordEnding(id: EndingId, picks: number[]) {
    const existing = endings.get(id);
    if (existing) existing.count++;
    else endings.set(id, { count: 1, sample: { entry, flags: [...flags], picks: [...picks] } });
  }

  function recordHandoff(id: HandoffId, picks: number[]) {
    const existing = handoffs.get(id);
    if (existing) existing.count++;
    else handoffs.set(id, { count: 1, sample: { entry, flags: [...flags], picks: [...picks] } });
  }

  function walk(scene: string, route: Route, picks: number[], idx?: number, label = 0): void {
    if (!VALID_SCENES.has(scene)) {
      throw new Error(`Invalid scene jump to "${scene}" from entry ${entry} (picks=${picks.join("")})`);
    }
    if (scene[0] !== entry[0]) {
      const expected = HANDOFFS[scene as HandoffId];
      if (!expected || expected.from !== entry[0]) {
        throw new Error(`Unexpected chapter transfer ${entry} -> ${scene} (picks=${picks.join("")})`);
      }
      if (!route.flags.includes(expected.flag)) {
        throw new Error(`Handoff ${entry} -> ${scene} missing flag ${expected.flag}`);
      }
      terminals++;
      recordHandoff(scene as HandoffId, picks);
      return;
    }

    const { tokens, next } = sceneFastIndex(scene);
    const { program } = loadScene(scene);
    const r = new Runner();
    r.load(scene, "", program, route, idx, label);
    r.tokens = tokens;

    for (let steps = 0; steps <= r.events.length; steps++) {
      const step = r.step(false, true);
      const pc = `${scene}/${r.idx}`;
      switch (step.kind) {
        case "line":
          r.idx = next[r.idx];
          break;
        case "movie":
          r.afterMovie();
          break;
        case "goto":
          return walk(step.target, route, picks, step.idx, step.label);
        case "choice": {
          if (!step.options.length) {
            throw new Error(`Dead-end choice with zero available options at ${pc}`);
          }
          const key = decisionKey(scene, r.idx, route);
          if (activeStates.has(key)) {
            throw new Error(`Infinite choice cycle detected at ${pc}`);
          }
          if (visitedChoiceStates.has(key)) return;
          visitedChoiceStates.add(key);
          activeStates.add(key);
          for (const opt of step.options) {
            forks++;
            choiceEdges.add(`${pc}/${opt.value}`);
            const nextRoute: Route = {
              ...route,
              g: [...route.g],
              flags: [...route.flags],
              stack: [...route.stack],
              pick: opt.value,
            };
            picks.push(opt.value);
            walk(scene, nextRoute, picks, r.idx + 1);
            picks.pop();
          }
          activeStates.delete(key);
          return;
        }
        case "end": {
          const spec = ENDINGS[scene as EndingId];
          if (!spec) {
            throw new Error(`Unexpected ending scene "${scene}" (picks=${picks.join("")})`);
          }
          if (!route.flags.includes(spec.flag)) {
            throw new Error(`Ending ${scene} missing completion flag ${spec.flag}`);
          }
          terminals++;
          recordEnding(scene as EndingId, picks);
          return;
        }
        case "wait":
          throw new Error(`Unexpected wait stop during fast walk at ${pc}`);
      }
    }
    throw new Error(`Infinite loop detected in scene ${scene} (picks=${picks.join("")})`);
  }

  const initialRoute = newRoute(flags);
  if (entry.startsWith("3") && !flags.includes(21)) initialRoute.preview = true;
  walk(entry, initialRoute, []);

  return {
    choiceStates: visitedChoiceStates.size,
    forks,
    terminals,
    choiceEdges,
    endings,
    handoffs,
  };
}

/** Drive a real GameSession to the next choice, endCard, or chapter boundary. */
function runToNextStop(game: GameSession, stopChapterPrefix?: string): "choice" | "endCard" | "handoff" {
  let guard = 60_000;
  while (guard-- > 0) {
    const r = game.runner!;
    if (game.endCard) return "endCard";
    if (game.choices.length) return "choice";
    if (stopChapterPrefix && r.scene[0] !== stopChapterPrefix) return "handoff";
    game.log.length = 0;
    if (game.wait) advance(game);
    else if (game.movie) game.dispatch({ type: "movieEnded" });
    else if (game.line) game.dispatch({ type: "advance" });
    else throw new Error(`Dead-end state in GameSession at ${r.scene}/${r.idx}`);
  }
  throw new Error(`Infinite loop in GameSession at ${game.runner?.scene}/${game.runner?.idx}`);
}

function createFastSession(flags: number[] | (() => number[]), unlocked: Set<number>, onExit: () => void) {
  const getFlags = typeof flags === "function" ? flags : () => flags;
  const game = session(
    {
      flags: getFlags,
      unlock: (values) => {
        for (const v of values) unlocked.add(v);
      },
      exit: onExit,
    },
    { skipUnread: true },
  );
  game.dispatch({ type: "reducedMotion", enabled: true });
  return game;
}

function assertCleanEndCardExit(game: GameSession, getExits: () => number) {
  const before = getExits();
  game.tick(1799);
  expect(getExits()).toBe(before);
  game.tick(1);
  expect(getExits()).toBe(before + 1);
}

test("exhaustive reachable choice-graph exploration + all 11 endings, 2 handoffs & full-trilogy GameSession runs", async () => {
  const started = performance.now();
  const repeatFlags = [0, 1, 3, 4, 5, 21];

  // 1. Exhaustively traverse every reachable choice fork across clean first-play & repeat-play regimes.
  const regimes: Array<{ label: string; entry: string; flags: number[] }> = [
    { label: "IC clean", entry: "1001", flags: [] },
    { label: "IC repeat", entry: "1001", flags: repeatFlags },
    { label: "CC clean", entry: "2001", flags: [0] },
    { label: "CC direct", entry: "2001", flags: [] },
    { label: "CC repeat", entry: "2001", flags: repeatFlags },
    { label: "Coda clean", entry: "3001", flags: [0, 3, 21] },
    { label: "Coda preview", entry: "3001", flags: [] },
    { label: "Coda repeat", entry: "3001", flags: repeatFlags },
    { label: "Kazusa novel", entry: "5000", flags: [] },
    { label: "Setsuna novel", entry: "5100", flags: [] },
  ];

  let totalChoiceStates = 0;
  let totalForks = 0;
  let totalTerminals = 0;
  const allChoiceEdges = new Set<string>();
  const endingSamples = new Map<EndingId, ChoiceWitness>();
  const handoffSamples = new Map<HandoffId, ChoiceWitness>();
  const endingCounts = new Map<EndingId, number>();
  const handoffCounts = new Map<HandoffId, number>();

  for (const regime of regimes) {
    const res = exploreExhaustive(regime.entry, regime.flags);
    totalChoiceStates += res.choiceStates;
    totalForks += res.forks;
    totalTerminals += res.terminals;
    for (const edge of res.choiceEdges) allChoiceEdges.add(edge);
    for (const [id, info] of res.endings) {
      endingCounts.set(id, (endingCounts.get(id) ?? 0) + info.count);
      if (!endingSamples.has(id)) endingSamples.set(id, info.sample);
    }
    for (const [id, info] of res.handoffs) {
      handoffCounts.set(id, (handoffCounts.get(id) ?? 0) + info.count);
      if (!handoffSamples.has(id)) handoffSamples.set(id, info.sample);
    }
  }

  expect([...endingSamples.keys()].sort()).toEqual(Object.keys(ENDINGS).sort());
  expect([...handoffSamples.keys()].sort()).toEqual(Object.keys(HANDOFFS).sort());
  expect(allChoiceEdges.size).toBe(63); // all 63 reachable script choice branches across CC + Coda

  // 2. Drive pure GameSession through a prefix-tree of all 11 endings + 2 handoffs,
  // verifying exact scene ID, end-card title, unlocked completion flag, and clean 1800ms exit.
  interface TreeNode {
    children: Map<number, TreeNode>;
    expectedEnd?: EndingId;
    expectedHandoff?: HandoffId;
  }
  const makeNode = (): TreeNode => ({ children: new Map() });
  const groupedTrees = new Map<string, { entry: string; flags: number[]; root: TreeNode }>();

  const registerWitness = (witness: ChoiceWitness, terminal: { end?: EndingId; handoff?: HandoffId }) => {
    const groupKey = `${witness.entry}|${witness.flags.join(",")}`;
    let group = groupedTrees.get(groupKey);
    if (!group) {
      group = { entry: witness.entry, flags: witness.flags, root: makeNode() };
      groupedTrees.set(groupKey, group);
    }
    let node = group.root;
    for (const pick of witness.picks) {
      let next = node.children.get(pick);
      if (!next) {
        next = makeNode();
        node.children.set(pick, next);
      }
      node = next;
    }
    if (terminal.end) node.expectedEnd = terminal.end;
    if (terminal.handoff) node.expectedHandoff = terminal.handoff;
  };

  for (const [id, witness] of endingSamples) registerWitness(witness, { end: id });
  for (const [id, witness] of handoffSamples) registerWitness(witness, { handoff: id });

  const verifiedEndings = new Set<EndingId>();
  const verifiedHandoffs = new Set<HandoffId>();

  for (const { entry, flags, root } of groupedTrees.values()) {
    const unlocked = new Set<number>();
    let exits = 0;
    const game = createFastSession(flags, unlocked, () => exits++);
    await game.start(entry);

    async function walkTree(node: TreeNode, last?: { save: SaveBlob; picked: { value: number }[] }) {
      const stop = runToNextStop(game, entry[0]);
      const r = game.runner!;
      if (stop === "endCard") {
        const id = node.expectedEnd!;
        expect(id, `Unexpected end card at ${r.scene}`).toBeDefined();
        const spec = ENDINGS[id];
        expect(r.scene).toBe(id);
        expect(game.endCard).toBe(spec.title);
        const item = completion([spec.flag], last ? [last] : []).items.find((item) => item.reached);
        expect(item?.decision, id).toBe(last);
        if (last) expect(item?.title).toBe(spec.title);
        expect(r.route.flags).toContain(spec.flag);
        expect(unlocked).toContain(spec.flag);
        assertCleanEndCardExit(game, () => exits);
        verifiedEndings.add(id);
        return;
      }
      if (stop === "handoff") {
        const id = node.expectedHandoff!;
        expect(id, `Unexpected handoff to ${r.scene}`).toBeDefined();
        const spec = HANDOFFS[id];
        expect(r.scene).toBe(id);
        expect(r.route.flags).toContain(spec.flag);
        expect(unlocked).toContain(spec.flag);
        verifiedHandoffs.add(id);
        return;
      }
      const save = game.captureSave()!;
      let branchIdx = 0;
      for (const [pick, child] of node.children) {
        expect(game.choices.some((c) => c.value === pick)).toBe(true);
        game.dispatch({ type: "choose", value: pick });
        await walkTree(child, { save, picked: [{ value: pick }] });
        if (++branchIdx < node.children.size) await game.restoreSave(save);
      }
    }

    await walkTree(root);
  }

  expect([...verifiedEndings].sort()).toEqual(Object.keys(ENDINGS).sort());
  expect([...verifiedHandoffs].sort()).toEqual(Object.keys(HANDOFFS).sort());

  // 3. True continuous full-trilogy playthroughs (New Game 1001 -> 2001 -> 3001 -> Coda True End),
  // carrying only real runtime-unlocked flags with ZERO manually seeded flags!
  const ccSetsunaPicks = handoffSamples.get("3001")!.picks;
  const kazusaTruePicks = endingSamples.get("3111")!.picks;
  const setsunaTruePicks = endingSamples.get("3211")!.picks;

  const runtimeFlags = new Set<number>();
  let trilogyExits = 0;
  const trilogy = createFastSession(
    () => [...runtimeFlags],
    runtimeFlags,
    () => trilogyExits++,
  );
  await trilogy.start("1001");

  // Phase 1: IC (1001) -> automatic handoff to CC (2001) with runtime-unlocked flag 0.
  expect(runToNextStop(trilogy, "1")).toBe("handoff");
  expect(trilogy.runner!.scene).toBe("2001");
  expect(runtimeFlags.has(0)).toBe(true);

  // Phase 2: CC Setsuna path (2001) -> automatic handoff to Coda (3001) with runtime-unlocked flag 21.
  let ccIdx = 0;
  while (true) {
    const stop = runToNextStop(trilogy, "2");
    if (stop === "handoff") break;
    expect(stop).toBe("choice");
    const pick = ccSetsunaPicks[ccIdx++];
    expect(pick).toBeDefined();
    trilogy.dispatch({ type: "choose", value: pick });
  }
  expect(ccIdx).toBe(ccSetsunaPicks.length);
  expect(trilogy.runner!.scene).toBe("3001");
  expect(runtimeFlags.has(21)).toBe(true);
  expect(Boolean(trilogy.runner!.route.preview)).toBe(false);

  // Phase 3: Branch at Coda's first choice to prove BOTH Kazusa TRUE END (3111) and Setsuna TRUE END (3211)
  // complete seamlessly from the exact same continuous New Game -> IC -> CC -> Coda runtime session.
  expect(runToNextStop(trilogy)).toBe("choice");
  const codaEntryChoiceSave = trilogy.captureSave()!;

  for (const [targetEnding, picks] of [
    ["3111", kazusaTruePicks],
    ["3211", setsunaTruePicks],
  ] as const) {
    await trilogy.restoreSave(codaEntryChoiceSave);
    for (let i = 0; i < picks.length; i++) {
      if (i > 0) expect(runToNextStop(trilogy)).toBe("choice");
      trilogy.dispatch({ type: "choose", value: picks[i] });
    }
    expect(runToNextStop(trilogy)).toBe("endCard");
    const spec = ENDINGS[targetEnding];
    expect(trilogy.runner!.scene).toBe(targetEnding);
    expect(trilogy.endCard).toBe(spec.title);
    expect(runtimeFlags.has(spec.flag)).toBe(true);
    assertCleanEndCardExit(trilogy, () => trilogyExits);
  }

  const elapsedMs = performance.now() - started;
  const formatPicks = (w: ChoiceWitness) => (w.picks.length ? w.picks.join("-") : "(linear)");
  console.log(
    `\nAll-Endings & Exhaustive Branch Verification PASSED in ${(elapsedMs / 1000).toFixed(2)}s\n` +
      `  Distinct choice states: ${totalChoiceStates} | Forks explored: ${totalForks} | Terminal runs: ${totalTerminals} | Unique choice edges: ${allChoiceEdges.size}\n` +
      `  Handoffs (2/2):\n` +
      Object.entries(HANDOFFS)
        .map(([id, s]) => {
          const w = handoffSamples.get(id as HandoffId)!;
          return `    ${s.label.padEnd(20)} -> ${id} (flag ${s.flag}) | sample=${w.entry}:[${formatPicks(w)}] (${handoffCounts.get(id as HandoffId)} paths)`;
        })
        .join("\n") +
      `\n  Endings (11/11):\n` +
      Object.entries(ENDINGS)
        .map(([id, s]) => {
          const w = endingSamples.get(id as EndingId)!;
          return `    ${id} ${s.title.padEnd(14)} (flag ${String(s.flag).padStart(2)}) | sample=${w.entry}:[${formatPicks(w)}] (${endingCounts.get(id as EndingId)} paths)`;
        })
        .join("\n") +
      `\n  Continuous full-trilogy runs: 1001 -> 2001 -> 3001 -> 3111 (和纱 TRUE END) & 3211 (雪菜 TRUE END) [zero seeded flags]`,
  );
}, 20_000);
