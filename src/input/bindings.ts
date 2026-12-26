import type { GameAction } from "../core/actions";
import type { GameSession } from "../core/session";
import { getInputPrefs } from "./input";

type Reader = Pick<GameSession, "loading" | "movie" | "panel" | "hidden" | "choices" | "selected">;

/** Physical key bindings, including native focus and non-selecting paging guards. */
export function bindGameKeys(reader: Reader, dispatch: (action: GameAction) => void) {
  function onKey(e: KeyboardEvent) {
    if (
      document.querySelector("dialog[open]") ||
      reader.loading ||
      reader.movie ||
      e.repeat ||
      e.ctrlKey ||
      e.metaKey ||
      e.altKey ||
      e.isComposing ||
      e.defaultPrevented
    )
      return;
    if (
      e.key !== "Escape" &&
      e.target instanceof HTMLElement &&
      (e.target.isContentEditable || e.target.matches("select,input,textarea"))
    )
      return;
    const { keys } = getInputPrefs();
    const key = e.key.toLowerCase();
    if (reader.hidden) {
      if (key === keys.hide || [" ", "Enter", "Escape", "ArrowRight"].includes(e.key)) {
        e.preventDefault();
        dispatch({ type: "advance" });
      }
      return;
    }
    const backlog = reader.panel === "history";
    if (
      e.key !== "Escape" &&
      (reader.panel || document.querySelector(".overlay, .controls-guide[open]")) &&
      !(backlog && key === keys.log)
    )
      return;
    const { choices, selected } = reader;
    if (key === keys.log) {
      e.preventDefault();
      dispatch(backlog ? { type: "closePanel" } : { type: "openPanel", panel: "history" });
    } else if (key === keys.quickSave || key === keys.quickLoad) {
      e.preventDefault();
      dispatch({ type: key === keys.quickSave ? "quickSave" : "quickLoad" });
    } else if (e.key === "PageUp") {
      e.preventDefault();
      dispatch({ type: "previousPage" });
    } else if (choices.length && e.key === "PageDown") {
      // Never select a route if a prompt appeared between paging commands.
      e.preventDefault();
    } else if (choices.length && ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.key)) {
      e.preventDefault();
      const index = selected + (e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0);
      if (index !== selected && choices[index]) dispatch({ type: "highlight", index, focus: true });
    } else if ([" ", "Enter", "ArrowRight", "PageDown"].includes(e.key)) {
      if (e.target instanceof HTMLButtonElement) return;
      e.preventDefault();
      dispatch(choices.length ? { type: "choose", value: choices[selected].value } : { type: "advance" });
    } else if (key === keys.fullscreen) {
      if (document.fullscreenElement) void document.exitFullscreen();
      else void document.documentElement.requestFullscreen();
    } else if (key === keys.auto) dispatch({ type: "toggleAuto" });
    else if (key === keys.hide) dispatch({ type: "toggleHide" });
    else if (key === keys.skip) dispatch({ type: "toggleSkip" });
    else if (
      e.key === "Escape" &&
      !document.querySelector(".overlay:not(.menu-overlay):not(.backlog-overlay)")
    ) {
      dispatch(reader.panel ? { type: "closePanel" } : { type: "openPanel", panel: "menu" });
    }
  }
  window.addEventListener("keydown", onKey);
  return () => window.removeEventListener("keydown", onKey);
}
