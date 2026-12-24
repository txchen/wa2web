export function isHlsUrl(src: string): boolean {
  return /\.m3u8(?:$|[?#])/i.test(src);
}

type HlsLike = {
  loadSource(url: string): void;
  attachMedia(el: HTMLMediaElement): void;
  startLoad(): void;
  recoverMediaError(): void;
  destroy(): void;
};

export interface AttachedVideo {
  ready?: Promise<void>;
  reload: () => void;
  destroy: () => void;
}

export function attachVideoSource(
  video: HTMLVideoElement,
  src: string,
  onFatalError?: () => void,
): AttachedVideo {
  let disposed = false;
  let runId = 0;
  let hlsInstance: HlsLike | null = null;
  let settleReady: ((err?: Error) => void) | null = null;

  // Chrome 147+ / Android Chrome report canPlayType for apple.mpegurl but still
  // require hls.js for reliable fMP4/AV1 HLS. Gate native HLS to Safari-like
  // engines (ManagedMediaSource or no standard MediaSource).
  const supportsNativeHls =
    Boolean(video.canPlayType("application/vnd.apple.mpegurl")) &&
    ("ManagedMediaSource" in window || !("MediaSource" in window));
  const useNative = !isHlsUrl(src) || supportsNativeHls;

  const isOffline = () => typeof navigator !== "undefined" && navigator.onLine === false;

  const cancelPending = () => {
    settleReady?.(new DOMException("HLS cancelled", "AbortError"));
    settleReady = null;
  };

  const destroyHls = () => {
    if (hlsInstance) {
      hlsInstance.destroy();
      hlsInstance = null;
    }
  };

  const handle: AttachedVideo = {
    reload() {
      if (disposed) return;
      if (useNative) {
        video.src = src;
        video.load();
      } else {
        cancelPending();
        destroyHls();
        startHls();
      }
    },
    destroy() {
      if (disposed) return;
      disposed = true;
      runId++;
      cancelPending();
      destroyHls();
      if (video.hasAttribute("src")) {
        video.removeAttribute("src");
        video.load();
      }
    },
  };

  const startHls = () => {
    const id = ++runId;
    let settled = false;
    handle.ready = new Promise<void>((resolve, reject) => {
      settleReady = (err) => {
        if (settled) return;
        settled = true;
        settleReady = null;
        if (err) reject(err);
        else resolve();
      };
    });
    // Prevent unhandled rejection if caller does not await `ready` before destroy/error.
    handle.ready.catch(() => {});

    void (async () => {
      try {
        const { default: Hls } = await import("hls.js");
        if (disposed || id !== runId) return;
        if (!Hls.isSupported()) {
          video.src = src;
          settleReady?.();
          return;
        }
        const hls = new Hls({
          enableWorker: true,
          lowLatencyMode: false,
        });
        hlsInstance = hls;
        let networkRetries = 0;
        let mediaRecoveries = 0;
        hls.on(Hls.Events.MANIFEST_PARSED, () => {
          if (!disposed && id === runId) settleReady?.();
        });
        hls.on(Hls.Events.ERROR, (_event, data) => {
          if (!data.fatal || disposed || id !== runId || hlsInstance !== hls) return;
          if (data.type === Hls.ErrorTypes.NETWORK_ERROR && networkRetries < 1 && !isOffline()) {
            networkRetries++;
            hls.startLoad();
            return;
          }
          if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRecoveries < 1) {
            mediaRecoveries++;
            hls.recoverMediaError();
            return;
          }
          destroyHls();
          settleReady?.(new Error("HLS load failed"));
          onFatalError?.();
        });
        hls.loadSource(src);
        hls.attachMedia(video);
      } catch {
        if (!disposed && id === runId) {
          settleReady?.(new Error("HLS load failed"));
          onFatalError?.();
        }
      }
    })();
  };

  if (useNative) {
    video.src = src;
  } else {
    startHls();
  }

  return handle;
}
