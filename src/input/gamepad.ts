import type { GameAction } from "../core/actions";
import type { SwipeDirection } from "../core/inputPrefs";
import type { GameSession } from "../core/session";

const buttons = [
  "confirm",
  "cancel",
  "log",
  "hide",
  "auto",
  "skip",
  "pageUp",
  "pageDown",
  "help",
  "menu",
  undefined,
  undefined,
  "up",
  "down",
  "left",
  "right",
] as const;
export type Command = NonNullable<(typeof buttons)[number]>;
export type Direction = SwipeDirection;
export function isDirection(command: Command): command is Direction {
  return command === "up" || command === "down" || command === "left" || command === "right";
}

export function supportsPad(pad: Gamepad | null): pad is Gamepad {
  return (
    !!pad?.connected &&
    (pad.mapping === "standard" || (pad.mapping === "" && pad.buttons.length >= 10 && pad.axes.length >= 2))
  );
}

/** One sampler per connection. A chord, including a button held on connection,
 * disarms the entire pad until neutral. Never catch up repeats after a stall. */
export function padSampler() {
  let armed = false;
  let stick = false;
  let held: Command | undefined;
  let nextRepeat = 0;
  return (pad: Gamepad, now: number) => {
    const x = pad.axes[0] || 0,
      y = pad.axes[1] || 0;
    const strength = Math.max(Math.abs(x), Math.abs(y));
    stick = strength >= (stick || (!armed && !held) ? 0.32 : 0.62);
    let command: Command | undefined;
    if (stick) command = Math.abs(x) > Math.abs(y) ? (x > 0 ? "right" : "left") : y > 0 ? "down" : "up";
    for (let i = 0; i < pad.buttons.length; i++) {
      if (!pad.buttons[i].pressed) continue;
      if (command || !buttons[i]) {
        armed = false;
        held = undefined;
        return;
      }
      command = buttons[i];
    }
    if (!command) {
      armed = true;
      held = undefined;
    } else if (armed) {
      armed = false;
      held = command;
      nextRepeat = now + 450;
      return { command, repeat: false };
    } else if (command !== held) {
      held = undefined;
    } else if (isDirection(command) && now >= nextRepeat) {
      nextRepeat = now + 100;
      return { command, repeat: true };
    }
  };
}

export type Reader = Pick<
  GameSession,
  "loading" | "movie" | "panel" | "hidden" | "auto" | "skip" | "choices" | "selected" | "line"
>;

/** Only a fresh confirm can select a script value. The session owns all
 * timing, read receipts, skip protection and rewind eligibility. */
export function gamepadAction(reader: Reader, command: Command): GameAction | undefined {
  if (reader.loading || reader.panel) return;
  if (reader.movie) {
    if (command === "confirm" || command === "cancel" || command === "menu") return { type: "movieEnded" };
    return;
  }
  if (reader.hidden) {
    if (command === "confirm" || command === "cancel" || command === "hide") return { type: "advance" };
    return;
  }
  const { choices, selected } = reader;
  if (choices.length && ["auto", "skip", "hide"].includes(command)) return;
  switch (command) {
    case "confirm":
      return choices.length ? { type: "choose", value: choices[selected].value } : { type: "advance" };
    case "cancel":
      if (reader.auto || reader.skip) return { type: "advance" };
      return { type: "openPanel", panel: "menu" };
    case "menu":
      return { type: "openPanel", panel: "menu" };
    case "log":
      return { type: "openPanel", panel: "history" };
    case "hide":
      return { type: "toggleHide" };
    case "auto":
      return { type: "toggleAuto" };
    case "skip":
      return { type: "toggleSkip" };
    case "pageUp":
      return { type: "previousPage" };
    case "pageDown":
      return { type: "replayVoice" };
    case "help":
      return;
  }
  if (choices.length) {
    if (command === "left" || command === "right") return;
    const index = selected + (command === "up" ? -1 : 1);
    if (choices[index]) return { type: "highlight", index, focus: true };
  } else if (reader.line && command === "up") return { type: "openPanel", panel: "history" };
}

export function skipHold() {
  let owner: string | number | undefined;
  return {
    start(source: string | number, reader: Reader, toggle: () => void) {
      if (
        owner !== undefined ||
        reader.hidden ||
        reader.panel ||
        reader.movie ||
        reader.loading ||
        reader.choices.length ||
        reader.skip ||
        !reader.line
      )
        return;
      toggle();
      if (reader.skip) owner = source;
    },
    release(reader: Reader, toggle: () => void, source = owner) {
      if (owner === undefined || owner !== source) return;
      owner = undefined;
      if (reader.skip) toggle();
    },
    get owner() {
      return owner;
    },
  };
}
export const glyphs = {
  xbox: ["A", "B", "X", "Y", "LB", "RB", "LT", "RT"],
  ps: ["×", "○", "□", "△", "L1", "R1", "L2", "R2"],
  switch: ["B", "A", "Y", "X", "L", "R", "ZL", "ZR"],
  position: ["下键", "右键", "左键", "上键", "左肩", "右肩", "左扳机", "右扳机"],
};
