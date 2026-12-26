<script setup lang="ts">
import { ref, onMounted, onUnmounted, watchPostEffect } from "vue";
import { usePortrait } from "./portrait";
import { readingStyle, type Typography } from "./readingStyle";
const props = defineProps<{
  settings: Typography;
  novel: boolean;
  full?: boolean;
  snapshot?: { canvas?: HTMLCanvasElement | null; frame?: HTMLElement | null; scroll: number };
}>();
const box = ref<HTMLElement>(),
  stage = ref<HTMLElement>(),
  layer = ref<HTMLElement>(),
  canvas = ref<HTMLCanvasElement | null>(null);
const { field, active: portrait, sample } = usePortrait(canvas, () => !props.novel);
function fit() {
  const el = stage.value!,
    w = innerWidth,
    h = innerHeight;
  const scale = props.full
    ? 1
    : Math.min(box.value!.clientWidth / w, (h < 480 ? 86 : w <= h ? 204 : 320) / h);
  box.value!.style.height = h * scale + "px";
  el.style.left = (box.value!.clientWidth - w * scale) / 2 + "px";
  el.style.transform = "scale(" + scale + ")";
  el.dataset.layout =
    document.querySelector<HTMLElement>(".app > .stage")?.dataset.layout ??
    (w <= h ? "portrait" : w >= 960 && h >= 600 ? "desktop" : "fold");
}
const resize = new ResizeObserver(fit);
onMounted(() => {
  fit();
  resize.observe(box.value!);
  resize.observe(stage.value!);
  const src = props.snapshot?.canvas;
  if (src) {
    canvas.value!.getContext("2d")?.drawImage(src, 0, 0, 1280, 720);
    sample();
  }
});
onUnmounted(() => resize.disconnect());
watchPostEffect(() => {
  const frame = props.snapshot?.frame;
  const host = layer.value;
  if (!frame || !host) return;
  const copy = frame.cloneNode(true) as HTMLElement;
  host.replaceChildren(copy);
  const body = copy.querySelector(".dialogue-body");
  if (body) body.scrollTop = props.snapshot!.scroll;
});
</script>
<template>
  <div class="preview-box" ref="box" inert aria-hidden="true">
    <div ref="stage" class="stage replica">
      <canvas
        ref="canvas"
        width="1280"
        height="720"
        :style="snapshot ? {} : { background: 'url(assets/bgs/root/T0000.png) center / cover' }"
      />
      <canvas v-if="portrait" ref="field" width="10" height="6" class="portrait-field" />
      <div ref="layer" :style="readingStyle(settings)" class="reading-layer" :class="{ 'novel-page': novel }">
        <article v-if="!snapshot?.frame" class="dialogue revealed">
          <div class="window-plate"><div class="snow-field" /></div>
          <header v-if="novel" class="novel-heading">电子小说</header>
          <div v-else class="dialogue-speaker">雪菜</div>
          <div class="dialogue-body">
            <div>「啊…」<br />终于，还是下起来了。</div>
          </div>
          <span class="dialogue-cue" />
        </article>
      </div>
    </div>
  </div>
</template>
