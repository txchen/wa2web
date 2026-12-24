import type { GameAction } from "../core/actions";
import type { ReaderLine } from "../core/session";
import type { Choice as ReaderChoice } from "../core/runner";
import { getInputPrefs, swipeDirection } from "./input";

type Dispatch = (action: GameAction) => void;
interface SurfaceInput {
  line: ReaderLine | null;
  choices: ReaderChoice[];
  blocked: boolean;
  hidden: boolean;
  interruptible: boolean;
  dispatch: Dispatch;
}

export function bindReadingGestures(
  surface: HTMLDivElement,
  body: () => HTMLDivElement | null,
  state: SurfaceInput,
) {
  const { dispatch } = state;
  const onAdvance = () => dispatch({ type: "advance" });
  let lastAdvance: { x: number; y: number; at: number; fromOverlay?: boolean } | null = null;
  let press: {
    id: number;
    x: number;
    y: number;
    started: number;
    moved: boolean;
    canSwipe: boolean;
    line: ReaderLine | null;
    choices: ReaderChoice[];
    interrupted: boolean;
  } | null = null;
  let cancelClick = false;
  const viewport = window.visualViewport;
  let tap:
    | {
        button: Element | null;
        width: number;
        height: number;
        scale: number;
        strip?: { id: number; x: number; y: number; started: number };
      }
    | undefined;
  const cancel = () => {
    press = null;
    cancelClick = true;
  };
  // A deliberate keyboard action (e.g. opening and closing help)
  // separates two touches even when they occur at the same coordinates.
  const endCluster = () => {
    lastAdvance = null;
  };
  const checkSize = () => {
    if (
      tap &&
      (tap.width !== innerWidth || tap.height !== innerHeight || tap.scale !== (viewport?.scale ?? 1))
    )
      cancel();
  };
  const resize = () => {
    checkSize();
    surface.toggleAttribute("data-zoomed", (viewport?.scale ?? 1) > 1.01);
  };
  // A second contact can land outside the reader (e.g. on the menu bar).
  // Invalidate the whole gesture even if the browser never starts a pinch.
  const controls = ".stage > .topbar,.stage .reading-menu";
  const contact = (e: PointerEvent) => {
    if (!e.isPrimary) {
      if (e.pointerType === "touch" && tap) cancel();
      return;
    }
    tap = undefined;
    if (
      e.pointerType !== "touch" ||
      !(e.target instanceof Element) ||
      !e.target.closest(".reading-layer," + controls)
    )
      return;
    cancelClick = false;
    tap = {
      button: e.target.closest("button"),
      width: innerWidth,
      height: innerHeight,
      scale: viewport?.scale ?? 1,
    };
    if (tap.button?.closest(controls))
      tap.strip = { id: e.pointerId, x: e.clientX, y: e.clientY, started: e.timeStamp };
  };
  // Both the strip and the menu sit outside the reading surface. Touch
  // capture can activate quick save after a hold or a drag off the button.
  const track = (e: PointerEvent) => {
    if (e.type === "pointerup") checkSize();
    // Resuming, loading or rewinding can uncover a branch under the very
    // same finger. Record the release before the click removes the layer.
    if (
      e.type === "pointerup" &&
      e.pointerType === "touch" &&
      e.isPrimary &&
      e.target instanceof Element &&
      e.target.closest(".stage :is(.menu-overlay,.save-overlay,.backlog-overlay)")
    ) {
      lastAdvance = { x: e.clientX, y: e.clientY, at: e.timeStamp, fromOverlay: true };
    }
    const strip = tap?.strip;
    if (!strip || strip.id !== e.pointerId || cancelClick) return;
    if (
      e.type === "pointercancel" ||
      e.timeStamp - strip.started >= 600 ||
      Math.hypot(e.clientX - strip.x, e.clientY - strip.y) > 10 ||
      !tap?.button?.contains(document.elementFromPoint(e.clientX, e.clientY))
    )
      cancel();
  };
  // Touch pointerup stays captured by the original element, but Chrome
  // hit-tests its click again after rotation. It may land on a different
  // branch or even outside the reading layer on a toolbar control.
  const guardClick = (e: MouseEvent) => {
    if (!tap || !e.detail) return;
    checkSize();
    const button = e.target instanceof Element ? e.target.closest("button") : null;
    const reject = cancelClick || button !== tap.button;
    tap = undefined;
    if (!reject) return;
    e.preventDefault();
    e.stopPropagation();
  };
  resize();
  window.addEventListener("resize", resize);
  viewport?.addEventListener("resize", resize);
  window.addEventListener("pointerdown", contact, true);
  window.addEventListener("pointermove", track, true);
  window.addEventListener("pointerup", track, true);
  window.addEventListener("pointercancel", track, true);
  window.addEventListener("click", guardClick, true);
  window.addEventListener("keydown", endCluster, true);
  window.addEventListener("blur", cancel);
  // A lock screen / app switch need not send blur or pointercancel.
  // Never turn the release of an old contact into a new page or choice.
  document.addEventListener("visibilitychange", cancel);
  window.addEventListener("pagehide", cancel);

  function contextMenu(e: MouseEvent) {
    if ((e as PointerEvent).pointerType === "touch") {
      e.preventDefault();
      e.stopPropagation();
    }
  }
  function down(e: PointerEvent) {
    const { blocked, choices, hidden, line, interruptible } = state;
    cancelClick = false;
    if (!e.isPrimary || e.button !== 0 || blocked) {
      press = null;
      cancelClick = true;
      return;
    }
    const button = (e.target as Element).closest("button");
    const touch = e.pointerType === "touch";
    const last = lastAdvance;
    lastAdvance = null;
    // A repeated page tap can land on a choice that was not there on
    // the first tap. Guard only this contact cluster, not the whole list.
    if (
      touch &&
      last &&
      (last.fromOverlay || (choices.length && button)) &&
      e.timeStamp - last.at < 260 &&
      Math.hypot(e.clientX - last.x, e.clientY - last.y) < 32
    ) {
      lastAdvance = { x: e.clientX, y: e.clientY, at: e.timeStamp, fromOverlay: last.fromOverlay };
      press = null;
      cancelClick = true;
      e.preventDefault();
      return;
    }
    // Stop before the next auto/skip tick can invalidate this contact.
    // Its release must not also advance the newly paused passage.
    const interrupt = touch && !button && !choices.length && !hidden && interruptible ? onAdvance : undefined;
    interrupt?.();
    const el = body();
    press = {
      id: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      started: e.timeStamp,
      moved: false,
      line,
      choices,
      interrupted: !!interrupt,
      canSwipe:
        !surface.hasAttribute("data-zoomed") &&
        !button &&
        !(el && el.contains(e.target as Node) && el.scrollHeight > el.clientHeight),
    };
  }
  function move(e: PointerEvent) {
    const p = press;
    if (p?.id === e.pointerId && Math.hypot(e.clientX - p.x, e.clientY - p.y) > 10) p.moved = true;
  }
  function up(e: PointerEvent) {
    const { blocked, choices, hidden, line } = state;
    const p = press;
    press = null;
    if (!p || p.id !== e.pointerId || blocked || p.line !== line || p.choices !== choices) {
      cancelClick = true;
      return;
    }
    const dx = e.clientX - p.x,
      dy = e.clientY - p.y;
    cancelClick = p.moved || Math.hypot(dx, dy) > 10;
    // A stationary press must not commit a choice on release. Keep normal
    // mouse activation, accessible synthetic clicks and slow swipes intact.
    if (e.pointerType === "touch" && !cancelClick && e.timeStamp - p.started >= 600) {
      cancelClick = true;
      return;
    }
    // A browser may suppress the first synthetic click after rotating or
    // swiping. Resolve the touch itself and consume any duplicate click.
    if (
      !cancelClick &&
      e.pointerType === "touch" &&
      !choices.length &&
      !(e.target as Element).closest("button")
    ) {
      cancelClick = true;
      if (p.interrupted) return;
      lastAdvance = { x: e.clientX, y: e.clientY, at: e.timeStamp };
      onAdvance();
      return;
    }
    if (!line || choices.length || !p.canSwipe || hidden) return;
    const prefs = getInputPrefs();
    const dir = swipeDirection(dx, dy);
    if (!prefs.enabled || !dir) return;
    switch (prefs.swipe[dir]) {
      case "log":
        dispatch({ type: "openPanel", panel: "history" });
        break;
      case "hide":
        dispatch({ type: "toggleHide" });
        break;
      case "menu":
        dispatch({ type: "openPanel", panel: "menu" });
        break;
      case "advance":
        if (!p.interrupted) onAdvance();
        break;
    }
  }
  function capture(e: MouseEvent) {
    if (state.blocked || (e.detail && cancelClick)) {
      e.preventDefault();
      e.stopPropagation();
    }
  }
  function click() {
    if (!state.choices.length) onAdvance();
  }
  surface.addEventListener("contextmenu", contextMenu);
  surface.addEventListener("pointerdown", down);
  surface.addEventListener("pointermove", move);
  surface.addEventListener("pointercancel", cancel);
  surface.addEventListener("pointerup", up);
  surface.addEventListener("click", capture, true);
  surface.addEventListener("click", click);
  return () => {
    surface.removeEventListener("contextmenu", contextMenu);
    surface.removeEventListener("pointerdown", down);
    surface.removeEventListener("pointermove", move);
    surface.removeEventListener("pointercancel", cancel);
    surface.removeEventListener("pointerup", up);
    surface.removeEventListener("click", capture, true);
    surface.removeEventListener("click", click);
    window.removeEventListener("resize", resize);
    viewport?.removeEventListener("resize", resize);
    window.removeEventListener("pointerdown", contact, true);
    window.removeEventListener("pointermove", track, true);
    window.removeEventListener("pointerup", track, true);
    window.removeEventListener("pointercancel", track, true);
    window.removeEventListener("click", guardClick, true);
    window.removeEventListener("keydown", endCluster, true);
    window.removeEventListener("blur", cancel);
    document.removeEventListener("visibilitychange", cancel);
    window.removeEventListener("pagehide", cancel);
  };
}
export function moveChoice(e: PointerEvent, index: number, dispatch: Dispatch) {
  const button = e.currentTarget as HTMLButtonElement;
  if (index < 0 || e.pointerType !== "mouse") return;
  // WebKit can synthesize a stationary mouse move over a
  // different row when the phone turns. A focused button
  // owns Enter, so keep focus and highlight in agreement.
  if (button.parentElement?.contains(document.activeElement)) {
    if (e.movementX || e.movementY) button.focus({ preventScroll: true });
  } else dispatch({ type: "highlight", index });
}
