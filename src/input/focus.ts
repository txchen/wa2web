export function controlsIn(root: HTMLElement) {
  return Array.from(
    root.querySelectorAll<HTMLElement>(
      "button:enabled, a[href], input:enabled:not([type='hidden']), select:enabled, summary, iframe, [tabindex='0']:not(:disabled)",
    ),
  ).filter(
    (el) =>
      el.isConnected &&
      el.getClientRects().length &&
      el.offsetWidth &&
      el.offsetHeight &&
      getComputedStyle(el).visibility === "visible" &&
      !el.closest(
        '[aria-hidden="true"], [aria-disabled="true"],[hidden], [inert], details:not([open]) > :not(summary)',
      ),
  );
}

/** Keep Tab focus inside an open dialog (menu / backlog / settings / manual / gallery / lightbox). */
export function trapTab(e: KeyboardEvent) {
  if (e.key !== "Tab") return;
  const root = e.currentTarget as HTMLElement;
  const els = controlsIn(root).filter((el) => el.tabIndex >= 0);
  if (els.length === 0) return;
  const first = els[0];
  const last = els[els.length - 1];
  const active = document.activeElement;
  if (e.shiftKey && (active === first || !els.some((el) => el === active))) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && active === last) {
    e.preventDefault();
    first.focus();
  }
}
