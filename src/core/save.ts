import type { Scenario } from "./flow.ts";
import type { SoundState } from "./sound.ts";
import type { SpriteStyle } from "./cast.ts";
import type { LayerTime } from "./overlays.ts";
import type { Weather } from "./weather.ts";

export interface SaveMeta {
  scene: string;
  scope: string;
  idx: number;
  label: string;
  at: string;
}

export interface SaveBlob extends SaveMeta {
  note?: string;
  version?: 1;
  cursor?: { kind: "line" | "movie" | "choice"; token: number };
  history?: HistoryLine[];
  sound?: SoundState;
  route?: import("./flow").Route;
  speaker?: number;
  bgStems?: string[] | null;
  tod?: number | null;
  chroma?: import("./types").Chroma;
  sprites: Record<string, string>;
  spriteStyle?: SpriteStyle;
  positions?: Record<string, number>;
  zoom?: number;
  exposure?: number;
  offsetY?: number;
  clockMs?: number;
  layerTimes?:LayerTime[];
  paragraph?: number;
  readOffset?: number;
  camera?: import("./camera").Camera;
  weather?: Weather | null;
  bg: string | null;
  filter: string | null;
}

export interface HistoryLine {
  speaker: string | null;
  text: string;
  voice?: string | null;
  stop?: Omit<SaveBlob,"history">;
}

// The script token stays stable when presentation instructions are added.
export function cursorAt(op: Scenario["ops"][number]): SaveBlob["cursor"] {
  if (op?.t === "line") return { kind: "line", token: op.token };
  if (op?.t === "movie") return { kind: "movie", token: op.id };
  if (op?.t === "choice") return { kind: "choice", token: op.options[0].token };
}

export function resumeIndex(blob: SaveBlob, program: Scenario): number {
  const { cursor, idx } = blob;
  if (blob.speaker && !program.ops.some(op => op.t === "speaker" && op.token === blob.speaker))
    throw new Error("存档中的说话人无效");
  const current = cursorAt(program.ops[idx]);
  if (!cursor) {
    let migrated=idx;
    for (const pc of program.inserted??[]) if (pc<=migrated) migrated++;
    if (cursorAt(program.ops[migrated])) return migrated;
  }
  if (cursor) {
    const matches = (other: SaveBlob["cursor"]) =>
      other?.kind === cursor.kind && other.token === cursor.token;
    if (matches(current)) return idx;
    const indices = program.ops.flatMap((op, i) => matches(cursorAt(op)) ? [i] : []);
    if (indices.length === 1) return indices[0];
  }
  throw new Error("存档位置与当前剧本不兼容");
}

// The timed-dialogue repair also added speaker commands. Old exports can
// already have a remapped cursor while still carrying the old speaker.
export function resumeSpeaker(blob: SaveBlob, program: Scenario, idx: number): number {
  const saved=blob.speaker ?? 0;
  if (!program.inserted?.length || idx<program.inserted[0] || program.ops[idx]?.t!=="line") return saved;
  for (let i=idx-1;i>=program.inserted[0];i--) {
    const op=program.ops[i];
    if (op.t==="speaker") {
      // 2001's token 595 replaced an explicit zero at the same PC.
      // All repaired speaker ranges are straight-line code.
      if (program.inserted.includes(i) || (blob.scene==="2001" && op.token===595)) return op.token;
      break;
    }
    if (op.t!=="effect" && op.t!=="line") break;
  }
  return saved;
}

// Both Coda callers enter the same two bodies at label 0. Matching the
// callee alone would let a save switch routes at Return. In 3014 G[22]=1
// bypasses the choice. Otherwise G[25] records the choice before option 1
// transfers to 3015 (SLoad clears pick) and option 2 stays in 3014.
function codaCaller(scene:string,g:number[]) {
  if (scene!=="3014_2" && scene!=="3014_3") return;
  if (g[22]===0 && g[25]===2) return {scene:"3014",pick:2};
  if ((g[22]===0 && g[25]===1) || (g[22]===1 && g[25]===0)) return {scene:"3015",pick:0};
}

// The reader passes a cloned route and a migrated PC. Each call site's
// idx is the first instruction *after* SCall, as in the saved frame.
type CallSite={scene:string;idx:number;label:number};
export async function validateReturnStack(point:SaveBlob,route:NonNullable<SaveBlob["route"]>,
    program:Scenario,pc:number,getCalls:(callee:string,caller:string)=>Promise<readonly CallSite[]>) {
  const {g,pick,stack}=route;
  const bad=()=>new Error("分支记录无效");
  const expected=codaCaller(point.scene,g);
  const frame=stack[0];
  // Direct links have no caller. None of the five SCalls nests another.
  if (!frame && !expected) return;
  if (stack.length>1 || (expected && (pick!==0 || (frame &&
      (frame.scene!==expected.scene || frame.pick!==expected.pick))))) throw bad();
  if (!frame && point.version!==undefined) throw bad();
  const parent=frame?.scene??expected!.scene;
  const sites=(await getCalls(point.scene,parent)).filter(s=>s.scene===parent);
  const call=frame ? sites.find(s=>s.idx===frame.idx) : sites.length===1 ? sites[0] : undefined;
  if (!call || !reachableFrom(program,call.label,pc)) throw bad();
  // Only repair an unversioned save after proving a unique, reachable
  // return address. Never silently replace a contradictory saved frame.
  if (!frame) stack.push({scene:parent,idx:call.idx,pick:expected!.pick});
}

// SCall can enter a different section of the same file (1012_030_2).
// A return, SLoad or title ends that section. Preserve both conditional
// arms since a register may have changed since the call.
function reachableFrom(program:Scenario,label:number,target:number) {
  const work=[program.entry[label]], seen=new Set<number>();
  while (work.length) {
    const pc=work.pop()!, op=program.ops[pc];
    if (!op || seen.has(pc)) continue;
    if (pc===target) return true;
    seen.add(pc);
    if (op.t==="return" || op.t==="goto" || op.t==="end") continue;
    if (op.t==="branch") {
      work.push(op.to);
      if (op.test===undefined) continue;
    }
    work.push(pc+1);
  }
  return false;
}
