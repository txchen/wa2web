import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, test } from "vite-plus/test";
import { defaultInputs } from "../src/core/inputPrefs";
import { getInputPrefs, reloadInputPrefs, saveInputPrefs } from "../src/input/input";
import { installHostBridge, type StorageChangeDetail } from "../src/output/io/hostBridge";
import { deleteSave, renameSave } from "../src/output/io/manualSaves";
import {
  DEFAULT_SETTINGS,
  gameFlags,
  saveSettings,
  unlock,
  writeAuto,
  writeCheckpoint,
  writeQuick,
  writeSave,
  type SaveBlob,
} from "../src/output/io/store";
import type { PackProfile } from "../tools/pack/types";
import { manifest, session } from "./helpers/headlessHarness";

class MemoryStorage implements Storage {
  private readonly data = new Map<string, string>();
  get length() {
    return this.data.size;
  }
  clear() {
    this.data.clear();
  }
  getItem(key: string) {
    return this.data.has(key) ? this.data.get(key)! : null;
  }
  key(index: number) {
    return [...this.data.keys()][index] ?? null;
  }
  removeItem(key: string) {
    this.data.delete(key);
  }
  setItem(key: string, value: string) {
    this.data.set(key, String(value));
  }
}

const origWindowDesc = Object.getOwnPropertyDescriptor(globalThis, "window");
const origLocalStorageDesc = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
const origSessionStorageDesc = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
const origFetch = globalThis.fetch;

let events: StorageChangeDetail[] = [];

beforeEach(() => {
  events = [];
  const ls = new MemoryStorage();
  const ss = new MemoryStorage();
  const target = new EventTarget();
  const fakeWindow = {
    addEventListener: target.addEventListener.bind(target),
    removeEventListener: target.removeEventListener.bind(target),
    dispatchEvent: target.dispatchEvent.bind(target),
  } as unknown as Window & typeof globalThis;

  fakeWindow.addEventListener("wa2:storage-change", (e) => {
    events.push((e as CustomEvent<StorageChangeDetail>).detail);
  });

  Object.defineProperty(globalThis, "window", { value: fakeWindow, configurable: true, writable: true });
  Object.defineProperty(globalThis, "localStorage", { value: ls, configurable: true, writable: true });
  Object.defineProperty(globalThis, "sessionStorage", { value: ss, configurable: true, writable: true });
  gameFlags(); // synchronize store.ts flag session cache with fresh test storage

  // Serve public/data/* for profile importSave schema verification.
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const rel = String(input).replace(/^\/+/, "");
    const text = readFileSync(`public/${rel}`, "utf8");
    return new Response(text, { status: 200 });
  }) as typeof fetch;
});

afterEach(() => {
  if (origWindowDesc) Object.defineProperty(globalThis, "window", origWindowDesc);
  else delete (globalThis as { window?: unknown }).window;
  if (origLocalStorageDesc) Object.defineProperty(globalThis, "localStorage", origLocalStorageDesc);
  if (origSessionStorageDesc) Object.defineProperty(globalThis, "sessionStorage", origSessionStorageDesc);
  globalThis.fetch = origFetch;
});

async function makeRealSave(scene = "1001"): Promise<SaveBlob> {
  const game = session();
  game.dispatch({ type: "reducedMotion", enabled: true });
  await game.start(scene);
  return game.captureSave()!;
}

describe("hostBridge storage events & window.__WA2_PROFILE__", () => {
  test("dispatches wa2:storage-change with expected kinds on manual, auto, settings, and progress writes", async () => {
    const save = await makeRealSave("1001");

    expect(writeSave(0, save)).toBe(true);
    expect(writeQuick(save)).toBe(true);
    renameSave(0, save, "测试备注");
    deleteSave(0, { ...save, note: "测试备注" });
    expect(writeAuto(save)).toBe(true);
    expect(writeCheckpoint(save)).toBe(true);
    saveSettings({ ...DEFAULT_SETTINGS, textSize: 120 });
    unlock([0, 21]);

    expect(events.map((e) => [e.kind, e.key])).toEqual([
      ["manual", "wa2.save.0"],
      ["manual", "wa2.save.quick"],
      ["manual", "wa2.save.0"],
      ["manual", "wa2.save.0"],
      ["auto", "wa2.save.auto"],
      ["auto", "wa2.checkpoints"],
      ["settings", "wa2.settings"],
      ["progress", "wa2.flags"],
    ]);
    for (const ev of events) {
      expect(typeof ev.timestamp).toBe("number");
      expect(ev.timestamp).toBeGreaterThan(0);
    }
  });

  test("window.__WA2_PROFILE__ exportAll / importAll / keys round-trips cleanly, emits import, and rejects malformed payloads", async () => {
    installHostBridge(manifest);
    const bridge = window.__WA2_PROFILE__!;
    expect(bridge).toBeDefined();

    const save = await makeRealSave("1001");
    writeSave(2, save);
    saveSettings({ ...DEFAULT_SETTINGS, textSize: 115, windowStyle: "classic" });
    unlock([0, 21]);
    localStorage.setItem("wa2.read.1001", "AQ==");
    localStorage.setItem("wa2.preload.slowUntil", "999999");

    const keys = bridge.keys();
    expect(keys).toContain("wa2.save.2");
    expect(keys).toContain("wa2.settings");
    expect(keys).toContain("wa2.flags");
    expect(keys).toContain("wa2.read.1001");
    expect(keys).not.toContain("wa2.preload.slowUntil");

    const snapshot = bridge.exportAll();
    const parsed = JSON.parse(snapshot) as {
      format: string;
      version: number;
      entries: Record<string, unknown>;
    };
    expect(parsed.format).toBe("wa2-web-profile");
    expect(parsed.version).toBe(1);
    expect(parsed.entries["wa2.save.2"]).toBeDefined();

    // Include custom input prefs in snapshot and stage a stale pending choice in sessionStorage.
    const customInput = {
      ...defaultInputs,
      swipe: { ...defaultInputs.swipe, up: "menu" as const },
    };
    expect(saveInputPrefs(customInput)).toBe(true);
    expect(getInputPrefs().swipe.up).toBe("menu");
    const snapshotWithInput = bridge.exportAll();

    // Wipe storage, reset in-memory input prefs to default, stage stale pending choice,
    // and verify importAll() restores both storage AND in-memory input prefs while clearing pending choice.
    localStorage.clear();
    reloadInputPrefs();
    expect(getInputPrefs().swipe.up).toBe(defaultInputs.swipe.up);
    sessionStorage.setItem("wa2.pending-choice.v1", '{"nonce":"stale"}');
    events = [];
    await bridge.importAll(snapshotWithInput);

    expect(events.some((e) => e.kind === "import" && e.key === null)).toBe(true);
    expect(JSON.parse(localStorage.getItem("wa2.flags")!)).toEqual([0, 21]);
    expect(JSON.parse(localStorage.getItem("wa2.settings")!).textSize).toBe(115);
    expect(localStorage.getItem("wa2.read.1001")).toBe("AQ==");
    expect(localStorage.getItem("wa2.save.2")).not.toBeNull();
    expect(getInputPrefs().swipe.up).toBe("menu");
    expect(sessionStorage.getItem("wa2.pending-choice.v1")).toBeNull();

    // Reject malformed payloads without clobbering existing storage.
    await expect(bridge.importAll("{not json")).rejects.toThrow();
    await expect(
      bridge.importAll(JSON.stringify({ format: "wrong", version: 1, entries: {} })),
    ).rejects.toThrow();
    expect(JSON.parse(localStorage.getItem("wa2.flags")!)).toEqual([0, 21]);
  });

  test("main.ts installs window.__WA2_PROFILE__ before awaiting window.__WA2_BEFORE_BOOT__", () => {
    const mainSrc = readFileSync("src/main.ts", "utf8");
    const installIdx = mainSrc.indexOf("installHostBridge()");
    const beforeBootIdx = mainSrc.indexOf("window.__WA2_BEFORE_BOOT__");
    expect(installIdx).toBeGreaterThan(-1);
    expect(beforeBootIdx).toBeGreaterThan(installIdx);
  });

  test("all three preserved pack profiles are valid and keep voice >= 14k audio", () => {
    for (const file of ["gameroom-default.json", "high-quality.json", "compact-500m.json"]) {
      const profile = JSON.parse(readFileSync(`tools/pack-profiles/${file}`, "utf8")) as PackProfile;
      expect(profile.name).toBe(file.replace(/\.json$/, ""));
      expect(profile.audio.format).toBe("opus");
      expect(profile.audio.voice.application).toBe("audio");
      expect(profile.audio.voice.channels).toBe(1);
      expect(Number.parseInt(profile.audio.voice.bitrate, 10)).toBeGreaterThanOrEqual(14);
      expect(profile.movies.mode).toBe("hls-lazy");
      expect(profile.movies.codec).toBe("av1");
    }
  });
});
