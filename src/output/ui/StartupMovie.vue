<script setup lang="ts">
import { ref, shallowRef, watchPostEffect } from "vue";
import { trapTab } from "../../input/focus";
import { audio } from "../audio/audio";
import { movieSkipped } from "./movieSkipped";
import { attachVideoSource } from "../video/hls";
const props = defineProps<{
  src: string;
  automatic: boolean;
  autoOpened?: boolean;
  toggle: () => void;
  notice: boolean;
  close: () => void;
}>();
const player = shallowRef<HTMLVideoElement>();
const muted = ref(false),
  paused = ref(false),
  failed = ref(false),
  credit = ref(false),
  ended = ref(false);
const isOffline = () => typeof navigator !== "undefined" && navigator.onLine === false;
const handleFailure = () => {
  if (props.autoOpened && isOffline()) props.close();
  else failed.value = true;
};
watchPostEffect((cleanup) => {
  const video = player.value!;
  let live = true,
    resume = false,
    frame = 0;
  const attachment = attachVideoSource(video, props.src, () => {
    if (live) handleFailure();
  });
  if (attachment.unsupported) {
    if (!isOffline()) movieSkipped();
    props.close();
    return;
  }
  const play = async () => {
    try {
      if (attachment.ready) await attachment.ready;
      if (!live || document.hidden) return;
      await video.play();
    } catch (e) {
      if (!live || document.hidden) return;
      if (e instanceof DOMException && e.name === "NotAllowedError" && !video.muted) {
        video.muted = true;
        muted.value = true;
        try {
          await video.play();
          return;
        } catch {
          /* Let the user explicitly start it. */
        }
        if (live) paused.value = true;
        return;
      }
      if (e instanceof DOMException && e.name === "AbortError") {
        if (live) paused.value = true;
        return;
      }
      if (live) handleFailure();
    }
  };
  const check = () => {
    if (video.currentTime >= 11.5) credit.value = true;
    else frame = requestAnimationFrame(check);
  };
  const key = (e: KeyboardEvent) => {
    if (e.key === "Escape" && !e.repeat) {
      e.preventDefault();
      e.stopPropagation();
      props.close();
    }
  };
  const visibility = () => {
    if (document.hidden) {
      resume = !video.paused;
      video.pause();
    } else if (resume) void play();
  };
  audio.setBgmDuck(true);
  document.addEventListener("visibilitychange", visibility);
  window.addEventListener("keydown", key, true);
  if (document.hidden) resume = true;
  else void play();
  frame = requestAnimationFrame(check);
  cleanup(() => {
    live = false;
    video.pause();
    attachment.destroy();
    cancelAnimationFrame(frame);
    audio.setBgmDuck(false);
    document.removeEventListener("visibilitychange", visibility);
    window.removeEventListener("keydown", key, true);
  });
});

// The ASS credit finishes at 15.50s, a little after the encoded video.
watchPostEffect((cleanup) => {
  if (!ended.value) return;
  const hold = Math.max(0, 15500 - (player.value?.duration ?? 15.5) * 1000);
  const handle = setTimeout(() => props.close(), hold);
  cleanup(() => clearTimeout(handle));
});

const playback = () => {
  const video = player.value!;
  if (!video.paused) video.pause();
  else
    void video.play().catch(() => {
      paused.value = true;
    });
};

function toggleMute() {
  player.value!.muted = !muted.value;
  muted.value = !muted.value;
}
</script>

<template>
  <div class="overlay startup" role="dialog" aria-modal="true" aria-label="启动影片" @keydown="trapTab">
    <video
      ref="player"
      playsinline
      preload="auto"
      @playing="paused = false"
      @pause="paused = true"
      @error="handleFailure"
      @ended="
        credit = true;
        ended = true;
      "
    />
    <div v-if="credit" class="startup-credits" aria-label="澄空学园 CK-GAL 中文化小组">
      <div>SUMISORA</div>
      <strong>澄空学园</strong>
      <div>CK-GAL中文化小组</div>
    </div>
    <span v-if="failed || notice" class="startup-error" role="status">{{
      failed ? "影片载入失败，仍可返回标题。" : "无法保存播放偏好。"
    }}</span>
    <nav aria-label="影片控制">
      <button data-back v-focus @click="close">返回标题</button>
      <template v-if="!failed && !ended">
        <button @click="playback">{{ paused ? "继续播放" : "暂停" }}</button>
        <button @click="toggleMute">{{ muted ? "开启声音" : "静音" }}</button>
      </template>
      <button :aria-pressed="automatic" @click="toggle">下次启动播放</button>
    </nav>
  </div>
</template>
