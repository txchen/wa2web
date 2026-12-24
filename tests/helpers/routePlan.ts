import { newRoute, type Route } from "../../src/core/flow";
import { Runner } from "../../src/core/runner";
import { loadScene } from "./headlessHarness";

// Plan witnesses, not coverage. Use Runner for all jumps, calls, register writes and
// locks. Between two control instructions a whole straight-line span needs just one
// witness. Only the later, unabridged GameSession playback counts towards coverage.
const blocks = new Map<string, { tokens: string[]; next: number[] }>();
function blockIndex(id: string) {
  let index = blocks.get(id);
  if (!index) {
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
    index = { tokens: txt.split(","), next };
    blocks.set(id, index);
  }
  return index;
}

export function planRoutes(entry: string, flags: number[], covered: Set<string>) {
  const seen = new Set<string>();
  const paths = new Set([""]);
  // Script values are one digit, not dense UI indices. Share choice prefixes.
  function need(key: string, path: string) {
    if (covered.has(key)) return;
    covered.add(key);
    while (!paths.has(path)) {
      paths.add(path);
      path = path.slice(0, -1);
    }
  }
  function walk(scene: string, route: Route, path: string, idx?: number, label = 0): void {
    if (scene[0] !== entry[0]) return; // next chapter has its own entry and unlock profiles
    const key = JSON.stringify([scene, idx, label, route]);
    if (seen.has(key)) return;
    seen.add(key);
    // On a Coda clear, CC bypasses two otherwise mandatory prompts.
    if (flags.includes(5) && (scene === "2024" || scene === "2503")) need(`repeat:${scene}`, path);
    const { tokens, next } = blockIndex(scene);
    const r = new Runner();
    r.load(scene, "", loadScene(scene).program, route, idx, label);
    r.tokens = tokens;
    for (let steps = 0; steps <= r.events.length; steps++) {
      const step = r.step();
      const pc = `${scene}/${r.idx}`;
      need(pc, path);
      switch (step.kind) {
        case "line":
          r.idx = next[r.idx];
          break;
        case "movie":
          r.afterMovie();
          break;
        case "goto":
          return walk(step.target, route, path, step.idx, step.label);
        case "choice":
          need(`${pc}:${step.options.map((o) => o.value)}`, path);
          for (const { value } of step.options) {
            need(`${pc}/${value}`, path + value);
            walk(
              scene,
              { ...route, g: [...route.g], flags: [...route.flags], stack: [...route.stack], pick: value },
              path + value,
              r.idx + 1,
            );
          }
          return;
        case "end":
          return;
        case "wait":
          throw new Error(`Unexpected planning wait at ${pc}`);
      }
    }
    throw new Error(`Planning loop in ${scene}`);
  }
  walk(entry, newRoute(flags), "");
  return paths;
}
