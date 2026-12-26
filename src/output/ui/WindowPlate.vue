<script setup lang="ts">
import { shallowRef, watchPostEffect, onUnmounted } from "vue";
const props = defineProps<{ novel: boolean; frames?: number; animated: boolean; paused: boolean }>();
const plate = shallowRef<HTMLDivElement>();
let animation: { effect: Animation; duration: number; elapsed: number } | undefined;
// Seek the linear effect on the stage's visible time. A compositor timeline
// otherwise runs through background suspension and long decoding frames
// while the script and background fade advance by at most 100 ms.
function tick(ms: number) {
  const current = animation;
  if (props.paused || !current || current.elapsed >= current.duration) return;
  current.elapsed = Math.min(current.duration, current.elapsed + ms);
  current.effect.currentTime = current.elapsed;
}
defineExpose({ tick });
watchPostEffect(() => {
  const { frames, novel, animated } = props;
  const el = plate.value!;
  const closing = frames !== undefined;
  // Re-enabling animations after skip keeps a fully open window open.
  const from = el.style.opacity ? Number(getComputedStyle(el).opacity) : closing ? 1 : 0;
  animation?.effect.cancel();
  animation = undefined;
  const to = closing ? 0 : 1;
  el.style.opacity = String(to);
  const duration = ((frames ?? (novel ? 30 : 15)) * 1000) / 60;
  if (animated && duration > 0 && from !== to && el.animate) {
    const effect = el.animate([{ opacity: from }, { opacity: to }], { duration, easing: "linear" });
    effect.pause();
    effect.currentTime = 0;
    animation = { effect, duration, elapsed: 0 };
  }
});
onUnmounted(() => animation?.effect.cancel());
</script>

<template>
  <div class="window-plate" ref="plate" aria-hidden="true"><div class="snow-field" /></div>
</template>
