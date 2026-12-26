export function isHlsUrl(src: string): boolean {
  return /\.m3u8(?:$|[?#])/i.test(src);
}

// The packer emits AV1-only fMP4 media playlists without a CODECS tag.
// Explicit AVC playlists and loose MP4s can play independently of AV1.
export function needsAv1(src: string) {
  return isHlsUrl(src) && !/(?:h264|avc1)/i.test(src);
}

export function supportsAv1(video: HTMLVideoElement) {
  const mime = 'video/mp4; codecs="av01.0.08M.08"';
  return !!globalThis.MediaSource?.isTypeSupported?.(mime) || !!video.canPlayType(mime);
}

export function selectMovieVariants(movies: Record<string, string | null>, video: HTMLVideoElement) {
  // Legacy manifests pair each HD key with a 480p variant (e.g. ic010 / ic011).
  for (const [key, src] of Object.entries(movies)) {
    if (!key.endsWith("0") || !src || !needsAv1(src)) continue;
    const alternate = movies[key.slice(0, -1) + "1"];
    if (alternate && !needsAv1(alternate) && !supportsAv1(video)) movies[key] = alternate;
  }
}

type HlsLike = {
  loadSource(url: string): void;
  attachMedia(el: HTMLMediaElement): void;
  startLoad(): void;
  recoverMediaError(): void;
  destroy(): void;
};

export interface AttachedVideo {
  unsupported?: boolean;
  ready?: Promise<void>;
  reload: () => void;
  destroy: () => void;
}

export function attachVideoSource(
  video: HTMLVideoElement,
  src: string,
  onFatalError?: () => void,
): AttachedVideo {
  if (needsAv1(src) && !supportsAv1(video)) {
    return { unsupported: true, reload() {}, destroy() {} };
  }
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
