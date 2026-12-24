import { watch } from "vue";

// Screen lock only. The session clock owns auto-read cadence.
export function useAutoRead(enabled: () => boolean) {
  watch(
    enabled,
    (enabled, _, cleanup) => {
      if (!enabled) return;
      const guide = document.querySelector<HTMLDialogElement>(".controls-guide");
      let stop: (() => void) | undefined,
        parked = false;
      const sync = () => {
        if (parked || document.hidden || guide?.open) {
          stop?.();
          stop = undefined;
          return;
        }
        if (stop) return;
        let active = true,
          lock: WakeLockSentinel | undefined;
        stop = () => {
          active = false;
          if (lock && !lock.released) void lock.release().catch(() => {});
        };
        // Browsers can refuse this for power, permission or platform reasons.
        void (async () => {
          try {
            lock = await navigator.wakeLock?.request("screen");
            if (!active && lock && !lock.released) await lock.release();
          } catch {
            /* Screen-lock support is optional. */
          }
        })();
      };
      const hide = () => {
        parked = true;
        sync();
      };
      const show = () => {
        parked = false;
        sync();
      };
      const observer = new MutationObserver(sync);
      if (guide) observer.observe(guide, { attributeFilter: ["open"] });
      document.addEventListener("visibilitychange", sync);
      window.addEventListener("pagehide", hide);
      window.addEventListener("pageshow", show);
      sync();
      cleanup(() => {
        observer.disconnect();
        document.removeEventListener("visibilitychange", sync);
        window.removeEventListener("pagehide", hide);
        window.removeEventListener("pageshow", show);
        stop?.();
      });
    },
    { immediate: true },
  );
}
