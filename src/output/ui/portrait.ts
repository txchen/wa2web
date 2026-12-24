import { shallowRef, computed, onUnmounted, watchPostEffect, type ShallowRef } from "vue";
import "./portrait.css";

// Sample the finished stage, including any transition, without loading the
// art twice or reading pixels back into JavaScript. Never run a second clock.
export function usePortrait(source: ShallowRef<HTMLCanvasElement | null>, enabled: () => boolean) {
  const query = matchMedia("(orientation: portrait) and (min-height: 500px)");
  const portrait = shallowRef(query.matches);
  const field = shallowRef<HTMLCanvasElement>();
  const active = computed(() => portrait.value && enabled());
  function sample() {
    const dest = field.value,
      scene = source.value;
    if (!dest || !scene || document.hidden) return;
    const ctx = dest.getContext("2d");
    if (!ctx) return;
    ctx.globalCompositeOperation = "copy";
    ctx.imageSmoothingQuality = "medium";
    ctx.drawImage(scene, 0, 0, dest.width, dest.height);
  }
  const update = () => {
    portrait.value = query.matches;
  };
  query.addEventListener("change", update);
  onUnmounted(() => query.removeEventListener("change", update));
  watchPostEffect((cleanup) => {
    if (!field.value) return;
    sample();
    const canvas = field.value;
    canvas.addEventListener("contextrestored", sample);
    cleanup(() => canvas.removeEventListener("contextrestored", sample));
  });
  return { sample, field, active };
}
