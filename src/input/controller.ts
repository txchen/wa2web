import type { GameAction } from "../core/actions";
import { dismiss } from "./browserBack";
import { controlsIn } from "./focus";
import {
  gamepadAction,
  isDirection,
  padSampler,
  supportsPad,
  type Command,
  type Direction,
  type Reader,
} from "./gamepad";
import { getInputPrefs } from "./input";

// The poller outlives keyed game views. Never re-arm a held button on a
// scene change, or retain the previous session after returning to title.
let player: { reader: Reader; dispatch: (action: GameAction) => void } | undefined;
export function bindController(reader: Reader, dispatch: (action: GameAction) => void) {
  player = { reader, dispatch };
  return () => {
    if (player?.reader === reader) player = undefined;
  };
}

function listenForPad(perform: (command: Command, repeat: boolean) => void) {
  if (!navigator.getGamepads) return () => {};
  const samplers = new Map<number, ReturnType<typeof padSampler>>();
  let frame = 0;
  function read(now: number) {
    frame = 0;
    if (document.hidden || !document.hasFocus()) return;
    let pads;
    try {
      pads = navigator.getGamepads();
    } catch {
      return; // Gamepad permission may be disabled in an embedded player.
    }
    let action;
    for (const index of samplers.keys()) if (!supportsPad(pads[index])) samplers.delete(index);
    for (const pad of pads) {
      if (!supportsPad(pad)) continue;
      const sample = samplers.get(pad.index) ?? padSampler();
      samplers.set(pad.index, sample);
      // Sample every connection, but never perform two actions in one frame.
      const input = sample(pad, now);
      action ??= input;
    }
    if (action) perform(action.command, action.repeat);
    if (samplers.size) frame = requestAnimationFrame(read);
  }
  const reset = () => {
    samplers.clear();
    if (!frame && !document.hidden) frame = requestAnimationFrame(read);
  };
  const events = ["gamepadconnected", "gamepaddisconnected", "blur", "focus"];
  reset();
  for (const name of events) window.addEventListener(name, reset);
  document.addEventListener("visibilitychange", reset);
  return () => {
    cancelAnimationFrame(frame);
    for (const name of events) window.removeEventListener(name, reset);
    document.removeEventListener("visibilitychange", reset);
  };
}

const directions: Record<string, Direction> = {
  ArrowUp: "up",
  ArrowDown: "down",
  ArrowLeft: "left",
  ArrowRight: "right",
};

function currentLayer() {
  const status = document.querySelector<HTMLElement>(".scene-status[open]");
  if (status) return status;
  const overlays = document.querySelectorAll<HTMLElement>(".overlay, .controls-guide[open]");
  const top = overlays[overlays.length - 1];
  return (
    top?.querySelector<HTMLElement>(".album-photo, .videohole") ??
    top ??
    document.querySelector<HTMLElement>(".title-wrap .menu")
  );
}

function focus(el: HTMLElement) {
  el.focus({ preventScroll: true });
  el.scrollIntoView({ block: "nearest", inline: "nearest" });
}

function adjust(el: HTMLElement, delta: number) {
  if (el instanceof HTMLSelectElement && el.length) {
    el.selectedIndex = (el.selectedIndex + delta + el.length) % el.length;
  } else if (el instanceof HTMLInputElement && el.type === "range") {
    if (delta < 0) el.stepDown();
    else el.stepUp();
  } else return false;
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
  return true;
}

function switchTab(layer: HTMLElement, delta: number) {
  // The library's chapter selector is nested inside its Journey tab.
  const group =
    layer.querySelector<HTMLElement>("[data-pad-tabs]:focus-within") ??
    layer.querySelector<HTMLElement>("select[data-pad-tabs]") ??
    layer.querySelector<HTMLElement>("[data-pad-tabs]");
  if (!group) return;
  if (group instanceof HTMLSelectElement) {
    focus(group);
    adjust(group, delta);
    return;
  }
  const tabs = controlsIn(group).filter((el) => el.hasAttribute("aria-pressed"));
  const index = tabs.findIndex((el) => el.getAttribute("aria-pressed") === "true");
  if (index < 0) return;
  const tab = tabs[(index + delta + tabs.length) % tabs.length];
  focus(tab);
  tab.click();
}

function moveFocus(layer: HTMLElement, command: Direction, pad = false) {
  const el = document.activeElement;
  const delta = command === "down" || command === "right" ? 1 : -1;
  if (
    (command === "left" || command === "right") &&
    el instanceof HTMLElement &&
    layer.contains(el) &&
    adjust(el, delta)
  )
    return;
  const options = controlsIn(layer).filter((item) => !(item instanceof HTMLIFrameElement));
  // The logo precedes the menu in DOM order. Keep New Game first.
  if (pad && layer.matches(".menu")) {
    const logo = document.querySelector<HTMLElement>(".startup-link:enabled");
    if (logo) options.push(logo);
  }
  if (!options.length) return;
  const i = options.findIndex((item) => item === el);
  const start = delta === 1 || (pad && layer.matches(".menu")) ? 0 : options.length - 1;
  focus(options[i < 0 ? start : (i + delta + options.length) % options.length]);
}

function pageLayer(layer: HTMLElement, delta: number) {
  if (layer.matches(".backlog-overlay")) {
    layer.dispatchEvent(new CustomEvent("pad-page", { detail: delta }));
    return;
  }
  const pane =
    layer.querySelector("iframe")?.contentDocument?.scrollingElement ??
    layer.querySelector(".port-body, .settings-scroll, .input-scroll, .save-library, .album-scroll") ??
    layer.querySelector(".panel");
  if (pane) pane.scrollTop += delta * pane.clientHeight * 0.8;
}

function navigate(layer: HTMLElement, command: Command) {
  const el = document.activeElement;
  const title = layer.matches(".menu");
  const delta = ["left", "up", "auto", "pageUp"].includes(command) ? -1 : 1;
  if (
    command === "cancel" ||
    command === "menu" ||
    (command === "log" && layer.matches(".backlog-overlay"))
  ) {
    if (layer.matches(".controls-guide")) (layer as HTMLDialogElement).close();
    else if (layer.matches(".scene-status")) layer.querySelector<HTMLElement>(".scene-exit")?.click();
    else if (layer.matches(".menu-overlay, .backlog-overlay")) player?.dispatch({ type: "closePanel" });
    else if (!title) dismiss(layer);
  } else if (command === "confirm") {
    if (
      el instanceof HTMLElement &&
      (layer.contains(el) || (title && el.matches(".startup-link"))) &&
      el.tabIndex >= 0
    ) {
      if (el instanceof HTMLSelectElement) adjust(el, 1);
      else el.click();
    } else if (layer.matches(".videohole")) dismiss(layer);
    else {
      moveFocus(layer, "down", true);
    }
  } else if (command === "auto" || command === "skip") {
    switchTab(layer, delta);
  } else if (layer.matches(".album-photo") && ["left", "right", "pageUp", "pageDown"].includes(command)) {
    layer.querySelector<HTMLElement>(delta < 0 ? "[data-pad-prev]" : "[data-pad-next]")?.click();
  } else if (
    command === "pageUp" ||
    command === "pageDown" ||
    (isDirection(command) && layer.matches(".controls-guide"))
  ) {
    pageLayer(layer, delta);
  } else if (isDirection(command)) moveFocus(layer, command, true);
}

// Physical reading arrows retain their original non-selecting semantics.
function readingDirection(direction: Direction) {
  if (direction !== "up" && direction !== "down") return false;
  const reader = player?.reader;
  if (!reader?.line || reader.hidden || reader.panel || reader.movie || reader.choices.length) return false;
  player?.dispatch(direction === "up" ? { type: "openPanel", panel: "history" } : { type: "advance" });
  return true;
}

export function installControls(openGuide: () => void) {
  function guideKey() {
    const layer = currentLayer();
    if (layer?.classList.contains("controls-guide")) {
      (layer as HTMLDialogElement).close();
    } else if (!layer || layer.matches(".menu, .menu-overlay")) {
      openGuide();
    }
  }

  // A direction that opens a panel or advances onto a choice is consumed.
  let repeatTarget: HTMLElement | null = null;
  const stopPad = listenForPad((command, repeat) => {
    document.body.classList.add("using-pad");
    const layer = currentLayer();
    const target = layer ?? document.querySelector<HTMLElement>(".story-choices");
    if (repeat && (!target || target !== repeatTarget)) return;
    repeatTarget = isDirection(command) ? target : null;
    if (command === "help") return guideKey();
    if (layer) {
      if (
        layer.matches(".menu") &&
        !isDirection(command) &&
        !document.activeElement?.matches(".menu button, .startup-link")
      )
        moveFocus(layer, "down", true);
      return navigate(layer, command);
    }
    if (!player) return;
    // A blocked movie also offers an explicit retry control. Without a
    // deliberate focus move, confirm always skips (even when autoplay failed).
    if (player.reader.movie) {
      const actions = document.querySelector<HTMLElement>(".movie-actions");
      if (actions && isDirection(command)) return moveFocus(actions, command, true);
      const el = document.activeElement;
      if (command === "confirm" && el instanceof HTMLButtonElement && actions?.contains(el))
        return el.click();
    }
    const action = gamepadAction(player.reader, command, getInputPrefs());
    if (action) player.dispatch(action);
  });

  function keyboard(event: KeyboardEvent) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
    const el = event.target;
    const layer = currentLayer();
    const arrow = directions[event.key];
    const editable =
      el instanceof HTMLSelectElement ||
      (el instanceof HTMLInputElement && !["checkbox", "range"].includes(el.type));
    if (editable && event.key !== "Escape") return;
    if (event.repeat && (arrow || [" ", "Enter", "Escape", "F1"].includes(event.key))) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (event.key === "F1" || event.key === "?") {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) guideKey();
    } else if (layer?.classList.contains("controls-guide")) {
      if (event.key === "Escape") {
        event.preventDefault();
        (layer as HTMLDialogElement).close();
      }
      // Keep other keys in the native dialog (Tab, scrolling, close button).
      if (!["Tab", "Enter", " "].includes(event.key)) event.stopPropagation();
    } else if (layer && arrow && !layer.classList.contains("album-photo")) {
      if (el instanceof HTMLInputElement && el.type === "range" && ["left", "right"].includes(arrow)) return;
      event.preventDefault();
      event.stopPropagation();
      moveFocus(layer, arrow);
    } else if (
      !layer &&
      arrow &&
      !event.defaultPrevented &&
      !event.shiftKey &&
      el instanceof HTMLElement &&
      !el.isContentEditable &&
      !el.matches("input,textarea,select") &&
      readingDirection(arrow)
    ) {
      event.preventDefault();
      event.stopPropagation();
    }
  }
  const pointer = () => document.body.classList.remove("using-pad");
  function context(event: MouseEvent) {
    if (event.button !== 2 || !(event.target instanceof Element)) return;
    const layer = currentLayer();
    if (layer?.classList.contains("backlog-overlay")) {
      event.preventDefault();
      dismiss(layer);
    } else if (!layer && event.target.closest(".reading-layer:not(.hidden-dialogue)")) {
      event.preventDefault();
      player?.dispatch({ type: "openPanel", panel: "history" });
    }
  }
  function wheel(event: WheelEvent) {
    if (
      event.ctrlKey ||
      event.metaKey ||
      event.deltaY >= 0 ||
      Math.abs(event.deltaX) > -event.deltaY ||
      !(event.target instanceof Element) ||
      !event.target.closest(".reading-layer:not(.hidden-dialogue)") ||
      currentLayer()
    )
      return;
    const scroll = event.target.closest(".dialogue-body, .story-choices");
    if (scroll && scroll.scrollTop > 0) return;
    event.preventDefault();
    player?.dispatch({ type: "openPanel", panel: "history" });
  }
  window.addEventListener("keydown", keyboard, true);
  window.addEventListener("pointerdown", pointer, true);
  window.addEventListener("contextmenu", context);
  window.addEventListener("wheel", wheel, { passive: false });
  return () => {
    stopPad();
    pointer();
    window.removeEventListener("keydown", keyboard, true);
    window.removeEventListener("pointerdown", pointer, true);
    window.removeEventListener("contextmenu", context);
    window.removeEventListener("wheel", wheel);
  };
}
