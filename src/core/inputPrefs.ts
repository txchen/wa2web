export const INPUT_KEY = "wa2.input";
export const directions = ["up", "down", "left", "right"] as const;
export const swipeActions = ["none", "log", "hide", "menu", "advance"] as const;
const originalKeys = ["log", "hide", "auto", "skip", "fullscreen"] as const;
export const shortcuts = [...originalKeys, "quickSave", "quickLoad"] as const;
export type SwipeDirection = typeof directions[number];
export type SwipeAction = typeof swipeActions[number];
export type Shortcut = typeof shortcuts[number];

export interface InputPrefs {
  rightClick: "hide" | "menu";
  prompts: "xbox" | "ps" | "switch" | "position";
  enabled: boolean;
  swipe: Record<SwipeDirection, SwipeAction>;
  keys: Record<Shortcut, string>;
}

export const defaultInputs: InputPrefs = {
  rightClick:"hide", prompts:"xbox",
  enabled: true,
  swipe: { up: "log", down: "hide", left: "none", right: "none" },
  keys: { log: "b", hide: "h", auto: "a", skip: "s", fullscreen: "f", quickSave: "q", quickLoad: "l" },
};

function exact(obj: unknown, names: readonly string[]): obj is Record<string, unknown> {
  return !!obj && typeof obj === "object" && !Array.isArray(obj) &&
    Object.keys(obj).length === names.length && names.every(name => Object.prototype.hasOwnProperty.call(obj,name));
}

export function isInputPrefs(value: unknown): value is InputPrefs {
  if (!exact(value, ["enabled", "swipe", "keys","rightClick","prompts"]) ||
    !["hide","menu"].some(v=>value.rightClick===v) || !["xbox","ps","switch","position"].some(v=>value.prompts===v) || typeof value.enabled !== "boolean") return false;
  const { swipe, keys } = value;
  return exact(swipe, directions) && exact(keys, shortcuts) &&
    directions.every(dir => swipeActions.some(action => action === swipe[dir])) &&
    shortcuts.every(action => typeof keys[action] === "string" && /^[a-z]$/.test(keys[action])) &&
    new Set(Object.values(keys)).size === shortcuts.length;
}

// Five-key profiles may already use Q or L. Keep every user binding, even
// when both are taken, and allocate the new actions from unused letters.
export function inputPrefs(value:unknown):InputPrefs|null {
  if (isInputPrefs(value)) return value;
  if (!exact(value,["enabled","swipe","keys"])) return null;
  const migrated={...defaultInputs,...value};
  if(isInputPrefs(migrated)) return migrated;
  if(!exact(value.keys,originalKeys))return null;
  const used=new Set(Object.values(value.keys));
  const spare=Array.from("uiopjkzxcvbnm").filter(letter=>!used.has(letter));
  const add=(key:string)=>used.has(key) ? spare.shift() : key;
  const next={...defaultInputs,...value,keys:{...value.keys,quickSave:add("q"),quickLoad:add("l")}};
  return isInputPrefs(next) ? next : null;
}
