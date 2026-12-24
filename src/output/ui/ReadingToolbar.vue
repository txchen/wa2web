<script setup lang="ts">
import { ref, shallowRef, computed, watchPostEffect } from "vue";
type Layout = "portrait" | "desktop" | "rail" | "fold";
type Props = {
  hidden: boolean;
  dialogue: boolean;
  mode?: "自动" | "跳过";
};

const atlas = new URL("assets/bgs/root/sys_00010.png", document.baseURI).href;

const props = defineProps<Props>();
const toolbar = shallowRef<HTMLDivElement>();
const toggle = shallowRef<HTMLButtonElement>();
const layout = ref<Layout>("portrait");
const wide = ref(false);
const open = ref(false);
const folded = computed(() => layout.value === "fold");
const expanded = computed(() => folded.value && open.value && !props.hidden);
const toolAtlas = 'url("' + atlas + '")';
function clicked(e: MouseEvent) {
  if (expanded.value && (e.target as Element).closest("[data-tool]")) open.value = false;
}
watchPostEffect((cleanup) => {
  const bar = toolbar.value!;
  const stage = bar.parentElement!;
  const update = () => {
    const w = stage.clientWidth,
      h = stage.clientHeight;
    const style = getComputedStyle(stage);
    const safe = (edge: string) => parseFloat(style.getPropertyValue("--safe-" + edge)) || 0;
    const right = Math.max(8, safe("right"));
    // Only the space outside the contained 16:9 frame is free for a rail.
    const gutter = (w - (h * 16) / 9) / 2;
    const room = h - Math.max(8, safe("top")) - Math.max(8, safe("bottom"));
    const next =
      w <= h
        ? "portrait"
        : w >= 960 && h >= 600
          ? "desktop"
          : gutter >= right + 44 + 4 && room >= 5 * 44
            ? "rail"
            : "fold";
    layout.value = next;
    const usable = w - Math.max(14, safe("right")) - Math.max(8, safe("left"));
    wide.value = next !== "rail" && w >= 540 && usable >= 10 * 44;
    open.value = false;
  };
  update();
  const resize = new ResizeObserver(update);
  resize.observe(stage);
  window.addEventListener("resize", update);
  document.addEventListener("fullscreenchange", update);
  cleanup(() => {
    resize.disconnect();
    window.removeEventListener("resize", update);
    document.removeEventListener("fullscreenchange", update);
  });
});

watchPostEffect((cleanup) => {
  if (props.hidden || !folded.value) open.value = false;
  if (!folded.value) return;
  const bar = toolbar.value!;
  const panel = props.dialogue ? bar.parentElement!.querySelector<HTMLElement>(".dialogue") : null;
  // The speaker, font size and number of lines can all move the top edge.
  const position = () => bar.style.setProperty("--fold-top", panel ? panel.offsetTop - 48 + "px" : "8px");
  position();
  const resize = new ResizeObserver(position);
  resize.observe(bar.parentElement!);
  if (panel) resize.observe(panel);
  cleanup(() => resize.disconnect());
});

watchPostEffect((cleanup) => {
  if (!expanded.value) return;
  const close = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || e.isComposing || document.querySelector("dialog[open]")) return;
    e.preventDefault();
    open.value = false;
    toggle.value?.focus({ preventScroll: true });
  };
  window.addEventListener("keydown", close, true);
  cleanup(() => window.removeEventListener("keydown", close, true));
});

watchPostEffect((cleanup) => {
  if (layout.value !== "desktop" || props.hidden) return;
  const bar = toolbar.value!,
    stage = bar.parentElement!;
  // The original brightens the strip in the bottom 56 of 720 pixels.
  // Leave all clicks outside the actual buttons available for reading.
  const move = (e: PointerEvent) => {
    if (e.pointerType !== "mouse") return;
    const r = bar.getBoundingClientRect();
    const band = Math.min(stage.clientWidth / 1280, stage.clientHeight / 720) * 56;
    bar.toggleAttribute("data-near", e.clientY >= r.bottom - band && e.clientY <= r.bottom);
  };
  const leave = () => bar.removeAttribute("data-near");
  stage.addEventListener("pointermove", move);
  stage.addEventListener("pointerleave", leave);
  cleanup(() => {
    leave();
    stage.removeEventListener("pointermove", move);
    stage.removeEventListener("pointerleave", leave);
  });
});
</script>

<template>
  <div v-if="expanded" class="toolbar-dismiss" @click="open = false" />
  <div
    ref="toolbar"
    class="topbar"
    :hidden="hidden"
    :data-layout="layout"
    role="group"
    aria-label="阅读工具栏"
    @click="clicked"
    :style="{ '--tool-atlas': toolAtlas }"
  >
    <img :src="atlas" hidden alt="" @error="toolbar?.setAttribute('data-fallback', '')" />
    <button
      v-if="folded"
      ref="toggle"
      type="button"
      class="toolbar-toggle"
      :aria-expanded="expanded"
      :aria-label="expanded ? '收起工具栏' : '展开工具栏' + (mode ? '（' + mode + '中）' : '')"
      @click="open = !expanded"
    >
      <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true" fill="currentColor">
        <path v-if="expanded" d="M9 5l7 7-7 7" stroke="currentColor" stroke-width="2" fill="none" />
        <path v-else-if="mode === '自动'" d="M6 3v18l14-9z" />
        <path v-else-if="mode === '跳过'" d="M3 5v14l9-7zm9 0v14l9-7z" />
        <template v-else><circle v-for="x in [5, 12, 19]" :key="x" :cx="x" cy="12" r="2" /></template>
      </svg>
    </button>
    <slot v-if="!folded || expanded" :wide="wide" />
  </div>
</template>
