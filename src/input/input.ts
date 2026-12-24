import {
  INPUT_KEY,
  defaultInputs,
  inputPrefs,
  isInputPrefs,
  type InputPrefs,
  type SwipeDirection,
} from "../core/inputPrefs.ts";

export const gestureNames = { up: "上滑", down: "下滑", left: "左滑", right: "右滑" };
export const actionNames = {
  none: "无操作",
  log: "查看历史",
  hide: "隐藏对白",
  advance: "继续阅读",
  menu: "打开菜单",
  auto: "自动阅读",
  skip: "跳过",
  fullscreen: "全屏",
  quickSave: "快速存档",
  quickLoad: "快速读档",
};

function load(): InputPrefs {
  try {
    const data: unknown = JSON.parse(localStorage.getItem(INPUT_KEY) ?? "null");
    return inputPrefs(data) ?? defaultInputs;
  } catch {
    return defaultInputs;
  }
}

let prefs = load();
const listeners = new Set<() => void>();
function publish(value: InputPrefs) {
  prefs = value;
  listeners.forEach((fn) => fn());
}
function sync(e: StorageEvent) {
  if (e.key === INPUT_KEY || e.key === null) publish(load());
}
function syncHostImport(e: Event) {
  const detail = (e as CustomEvent<{ kind?: string }>).detail;
  if (detail?.kind === "import") publish(load());
}
export function reloadInputPrefs() {
  publish(load());
}
export function subscribeInputPrefs(fn: () => void) {
  if (!listeners.size) {
    window.addEventListener("storage", sync);
    window.addEventListener("wa2:storage-change", syncHostImport);
  }
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
    if (!listeners.size) {
      window.removeEventListener("storage", sync);
      window.removeEventListener("wa2:storage-change", syncHostImport);
    }
  };
}
export const getInputPrefs = () => prefs;
export function saveInputPrefs(next: InputPrefs) {
  if (!isInputPrefs(next)) return false;
  publish(next);
  try {
    localStorage.setItem(INPUT_KEY, JSON.stringify(next));
    if (
      typeof window !== "undefined" &&
      typeof window.dispatchEvent === "function" &&
      typeof CustomEvent !== "undefined"
    ) {
      window.dispatchEvent(
        new CustomEvent("wa2:storage-change", {
          detail: { kind: "settings", key: INPUT_KEY, timestamp: Date.now() },
        }),
      );
    }
    return true;
  } catch {
    return false;
  }
}

export function swipeDirection(dx: number, dy: number): SwipeDirection | null {
  const x = Math.abs(dx),
    y = Math.abs(dy);
  if (Math.max(x, y) < 56) return null;
  if (y >= x * 1.5) return dy < 0 ? "up" : "down";
  if (x >= y * 1.5) return dx < 0 ? "left" : "right";
  return null;
}
