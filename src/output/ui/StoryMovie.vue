<script setup lang="ts">
import { ref, computed, shallowRef, watchPostEffect } from "vue";
import { beginLoad } from "../io/loadStatus";
import { movieSkipped } from "./movieSkipped";
import { attachVideoSource, type AttachedVideo } from "../video/hls";

type Status = "waiting" | "playing" | "blocked" | "failed";

type MovieProps = {
  src: string;
  onFinish: () => void;
  inactive?: boolean;
  onBuffered?: (ready: boolean, remainingMs?: number) => void;
};

// The skip button can uncover the menu at exactly the same coordinates,
// or another film. The stage outlives this player. Keep the guard local
// to that stage and retire it on the next distinct contact, without a timer.
function guardSkipRepeat(stage: HTMLElement, x: number, y: number, at: number) {
  const release = new AbortController();
  const options = { capture: true, signal: release.signal };
  let repeat = false;
  stage.addEventListener(
    "pointerdown",
    (e) => {
      if (!e.isPrimary) return;
      if (
        e.pointerType !== "touch" ||
        e.timeStamp - at >= 260 ||
        Math.hypot(e.clientX - x, e.clientY - y) >= 32
      ) {
        release.abort();
        return;
      }
      repeat = true;
      e.preventDefault();
      e.stopPropagation();
    },
    options,
  );
  // Touch browsers may synthesize a click even after a cancelled down.
  stage.addEventListener(
    "click",
    (e) => {
      if (!repeat || !e.detail) return;
      repeat = false;
      e.preventDefault();
      e.stopPropagation();
    },
    options,
  );
}

const props = defineProps<MovieProps>();
const player = shallowRef<HTMLVideoElement>();
let attachment: AttachedVideo | undefined;
let offset = 0,
  version = 0,
  finished = false,
  preloadFailed = false;
const status = ref<Status>("waiting");
const slow = ref(false);
const visible = ref(!document.hidden);
const isOffline = () => typeof navigator !== "undefined" && navigator.onLine === false;
// Native media controls and the OS may pause independently of our
// visibility handler. A tap should offer to resume, never skip that pause.
const paused = (v: HTMLVideoElement) => {
  if (document.hidden || !v.paused || v.ended || v.error || finished) return;
  if (status.value !== "failed") status.value = "blocked";
};
const finish = () => {
  if (finished) return;
  finished = true;
  props.onFinish();
};
const failed = () => {
  if (isOffline()) finish();
  else status.value = "failed";
};
const play = async (reload = false) => {
  const v = player.value;
  if (!v || finished) return;
  const id = ++version;
  status.value = "waiting";
  slow.value = false;
  if (reload) {
    if (attachment) attachment.reload();
    else v.load();
  }
  try {
    if (attachment?.ready) await attachment.ready;
    if (id !== version || finished) return;
    await v.play();
  } catch (e) {
    if (id !== version || finished) return;
    if (e instanceof DOMException && e.name === "NotAllowedError") status.value = "blocked";
    else if (e instanceof DOMException && e.name === "AbortError" && v.paused && !v.error) paused(v);
    else failed();
  }
};
watchPostEffect((cleanup) => {
  const v = player.value!;
  const current = attachVideoSource(v, props.src, () => {
    if (props.inactive) preloadFailed = true;
    else failed();
  });
  attachment = current;
  cleanup(() => {
    if (attachment === current) attachment = undefined;
    current.destroy();
  });
});
watchPostEffect((cleanup) => {
  const v = player.value!;
  // Pausing alone leaves the movie buffering after a skip.
  // Keep the Range transfer only when handing this element to the player.
  if (props.inactive) return;
  if (attachment?.unsupported) {
    if (!isOffline()) movieSkipped();
    finish();
    return;
  }
  const begin = () => {
    const reload = preloadFailed;
    preloadFailed = false;
    void play(reload);
  };
  let resume = document.hidden;
  visible.value = !document.hidden;
  if (!resume) begin();
  const visibility = () => {
    visible.value = !document.hidden;
    if (document.hidden) {
      resume = !v.paused && !v.ended;
      if (resume) {
        version++;
        v.pause();
      }
    } else if (resume) {
      resume = false;
      begin();
    } else paused(v);
  };
  document.addEventListener("visibilitychange", visibility);
  cleanup(() => {
    document.removeEventListener("visibilitychange", visibility);
    version++;
    v.pause();
  });
});
watchPostEffect((cleanup) => {
  if (props.inactive || attachment?.unsupported || !visible.value || status.value !== "waiting" || slow.value)
    return;
  const timer = setTimeout(() => {
    if (!document.hidden) slow.value = true;
  }, 10000);
  cleanup(() => clearTimeout(timer));
});
const manual = computed(
  () => status.value === "blocked" || status.value === "failed" || (status.value === "waiting" && slow.value),
);
watchPostEffect((cleanup) => {
  const video = player.value;
  if (
    props.inactive ||
    attachment?.unsupported ||
    !visible.value ||
    !video ||
    manual.value ||
    status.value !== "waiting"
  )
    return;
  const task = beginLoad("movie", props.src);
  const update = () => {
    if (!Number.isFinite(video.duration)) return;
    let buffered = 0;
    for (let i = 0; i < video.buffered.length; i++)
      buffered += video.buffered.end(i) - video.buffered.start(i);
    if (buffered > 0) task.progress(buffered, video.duration);
  };
  update();
  video.addEventListener("progress", update);
  cleanup(() => {
    video.removeEventListener("progress", update);
    task.finish();
  });
});
const activate = () => (manual.value ? void play(status.value !== "blocked") : finish());
watchPostEffect((cleanup) => {
  if (props.inactive) return;
  const key = (e: KeyboardEvent) => {
    if (
      e.defaultPrevented ||
      e.repeat ||
      e.ctrlKey ||
      e.altKey ||
      e.metaKey ||
      document.querySelector(".overlay, dialog[open]")
    )
      return;
    if (e.key === "Escape") {
      e.preventDefault();
      finish();
    } else if (!(e.target instanceof HTMLButtonElement) && (e.key === " " || e.key === "Enter")) {
      e.preventDefault();
      activate();
    }
  };
  window.addEventListener("keydown", key);
  cleanup(() => window.removeEventListener("keydown", key));
});
let touch:
  | {
      id: number;
      x: number;
      y: number;
      at: number;
      button: Element | null;
      width: number;
      height: number;
      cancelled: boolean;
    }
  | undefined;
const track = (e: PointerEvent) => {
  const p = touch;
  if (!p || p.id !== e.pointerId) return;
  if (
    e.type === "pointercancel" ||
    e.timeStamp - p.at >= 600 ||
    Math.hypot(e.clientX - p.x, e.clientY - p.y) > 10
  )
    p.cancelled = true;
};
const skip = (e: MouseEvent) => {
  e.stopPropagation();
  const p = touch,
    stage = (e.currentTarget as HTMLElement).closest<HTMLElement>(".stage");
  if (stage && p && e.detail) guardSkipRepeat(stage, p.x, p.y, e.timeStamp);
  finish();
};

function down(e: PointerEvent) {
  if (!e.isPrimary) {
    if (touch) touch.cancelled = true;
    return;
  }
  touch =
    e.pointerType === "touch"
      ? {
          id: e.pointerId,
          x: e.clientX,
          y: e.clientY,
          at: e.timeStamp,
          width: innerWidth,
          height: innerHeight,
          button: (e.target as Element).closest("button"),
          cancelled: false,
        }
      : undefined;
}
function capture(e: MouseEvent) {
  const p = touch;
  if (!p || !e.detail) return;
  // A finger held during a source change, rotation or retry prompt must
  // not be treated as an intentional skip on a different control.
  if (
    p.cancelled ||
    innerWidth !== p.width ||
    innerHeight !== p.height ||
    p.button !== (e.target as Element).closest("button")
  ) {
    e.preventDefault();
    e.stopPropagation();
  }
}
function metadata() {
  const v = player.value;
  if (v && offset > 0) v.currentTime = Math.min(offset, Math.max(0, v.duration - 0.1));
}
function timeUpdate() {
  // Clearing the source on teardown can queue one final timeupdate.
  const v = player.value;
  if (!v) return;
  const { inactive, onBuffered } = props;
  if (v.currentTime > 0) offset = v.currentTime;
  if (inactive || !onBuffered || finished || v.ended || v.paused || v.seeking || v.error) return;
  // canplaythrough is an estimate. Only use the quiet part of a
  // playing movie when its entire remaining timeline is in memory.
  const ranges = v.buffered,
    last = ranges.length - 1;
  onBuffered(
    v.currentTime >= 2 &&
      Number.isFinite(v.duration) &&
      last >= 0 &&
      ranges.start(last) <= v.currentTime &&
      ranges.end(last) >= v.duration - 0.05,
    ((v.duration - v.currentTime) * 1000) / v.playbackRate,
  );
}
function playing() {
  status.value = "playing";
  slow.value = false;
}
function waiting() {
  if (status.value === "playing") status.value = "waiting";
}
function error() {
  if (props.inactive) preloadFailed = true;
  else failed();
}
</script>

<template>
  <div
    :hidden="inactive"
    :class="inactive ? undefined : 'videohole'"
    @click="!inactive && (manual ? activate() : skip($event))"
    @pointerdown="down"
    @pointermove="track"
    @pointercancel="track"
    @pointerup="track"
    @click.capture="capture"
  >
    <video
      ref="player"
      playsinline
      preload="auto"
      @ended="!inactive && finish()"
      @loadedmetadata="metadata"
      @timeupdate="timeUpdate"
      @playing="playing"
      @pause="!inactive && player && paused(player)"
      @waiting="waiting"
      @error="error"
    />
    <template v-if="!inactive">
      <div v-if="manual" class="movie-actions" @click.stop>
        <p role="status">
          {{
            status === "blocked"
              ? "浏览器暂停了自动播放"
              : status === "failed"
                ? "影片载入失败，请检查网络或视频格式"
                : "影片缓冲时间较长"
          }}
        </p>
        <button @click="activate">{{ status === "blocked" ? "播放影片" : "重试播放" }}</button>
        <button @click="skip">跳过影片</button>
      </div>
      <button v-else class="mvhint" @click="skip">点击跳过影片</button>
    </template>
  </div>
</template>
