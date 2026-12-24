<script setup lang="ts">
import { ref, shallowRef, watchPostEffect, onMounted, onUnmounted, nextTick } from "vue";
import { readAuto, type SaveBlob } from "../io/store";
import { extraSeries } from "../../core/extras";
import SaveLibrary from "./SaveLibrary.vue";
import { trapTab } from "../../input/focus";
import Startup from "./Startup.vue";
import ControlsButton from "./ControlsButton.vue";
import "./title.css";
import TitleSnow from "./TitleSnow.vue";
import ManualView from "./ManualView.vue";
import PortCredits from "./PortCredits.vue";
import "./extras.css";

interface Props {
  scenes: string[];
  startup: string | null;
  firstVisit: boolean;
  onPrepare: (scene: string) => void;
  onNew: () => void;
  onContinue: (save: SaveBlob) => void;
  onSettings: () => void;
  onManual: () => void;
  onChapter: (scene: string) => void;
  onAuto: () => void;
  onGallery: () => void;
  onExtra: (scene: string) => void;
}

const props = defineProps<Props>();
const backgroundReady = ref(false);
const title = shallowRef<HTMLDivElement>();
const credits = shallowRef<InstanceType<typeof PortCredits>>();
const auto = readAuto();
const bank = auto && auto.scene < "2001" ? "ic" : "root";
const stem = "assets/bgs/" + bank + "/T0000";
type Panel = "load" | "extra" | "notice" | "manual" | "chapter";
const panel = ref<Panel | null>(null);
let trigger: HTMLButtonElement | null = null;
function open(e: MouseEvent, page: Panel) {
  trigger = e.currentTarget as HTMLButtonElement;
  panel.value = page;
}
function close() {
  panel.value = null;
}
// Restore in the DOM patch, before mutation observers and the next pad poll.
watchPostEffect(() => {
  if (panel.value) return;
  trigger?.focus();
  trigger = null;
});
function back() {
  panel.value = "notice";
  nextTick(() => credits.value?.focusManual());
}
const items = [
  { name: "新游戏", label: "开始游戏", action: () => props.onNew() },
  { name: "读档", label: "继续游戏", action: (e: MouseEvent) => open(e, "load") },
  { name: "设定", label: "系统设置", action: () => props.onSettings() },
  { name: "回想", label: "回想", action: () => props.onGallery() },
  { name: "追加", label: "电子小说", action: (e: MouseEvent) => open(e, "extra") },
  { name: "移植说明", label: "移植说明", action: (e: MouseEvent) => open(e, "notice") },
];
watchPostEffect((cleanup) => {
  if (auto || !backgroundReady.value) return;
  const timer = setTimeout(() => {
    if (!document.querySelector(".overlay,dialog[open]")) props.onPrepare("1001");
  }, 400);
  cleanup(() => clearTimeout(timer));
});
function onKey(e: KeyboardEvent) {
  if (e.key === "Escape" && !e.repeat && panel.value && panel.value !== "manual") close();
  if (document.querySelector(".overlay, .controls-guide[open]")) return;
  if (e.key === "Enter" && document.activeElement?.tagName !== "BUTTON") props.onNew();
}
onMounted(() => {
  document.title = "WHITE ALBUM 2 ～closing chapter～";
  const root = title.value!;
  window.addEventListener("keydown", onKey);
  onUnmounted(() => {
    window.removeEventListener("keydown", onKey);
    for (const image of root.querySelectorAll("img")) if (!image.complete) image.removeAttribute("src");
  });
});
</script>

<template>
  <div class="title-wrap" ref="title">
    <img class="title-bg" :data-bank="bank" :src="stem + '.png'" alt="" @load="backgroundReady = true" />
    <TitleSnow />
    <Startup :src="startup" :first-visit="firstVisit" />
    <div class="menu">
      <button
        v-for="(item, i) in items"
        :key="item.name"
        class="title-item"
        :aria-label="item.name"
        @click="item.action($event)"
        @pointerenter="i === 0 && onPrepare('1001')"
        @focus="i === 0 && onPrepare('1001')"
      >
        <span class="title-type" aria-hidden="true">{{ item.label }}</span>
      </button>
      <div class="title-tools">
        <button
          v-if="auto"
          @click="onAuto"
          aria-label="自动档"
          @pointerenter="onPrepare(auto.scene)"
          @focus="onPrepare(auto.scene)"
        >
          <svg viewBox="0 0 24 24"><path d="M4 10a8.5 8.5 0 1 1 1 6M4 4v6h6M12 7v5l3 2" /></svg>
        </button>
        <button aria-label="章节选择" @click="open($event, 'chapter')">
          <svg viewBox="0 0 24 24"><path d="M8 5h13M8 12h13M8 19h13M3 5h.5M3 12h.5M3 19h.5" /></svg>
        </button>
        <button aria-label="手册" @click="onManual">
          <svg viewBox="0 0 24 24"><path d="M12 6q-4-3-10-1v14q6-2 10 1 4-3 10-1V5q-6-2-10 1v14" /></svg>
        </button>
        <ControlsButton icon />
      </div>
    </div>
    <img class="title-credit" alt="©2009,2011 Leaf / AQUAPLUS" src="assets/bgs/root/T0020.png" />
    <PortCredits
      v-if="panel === 'notice'"
      ref="credits"
      :close="close"
      :open-manual="() => (panel = 'manual')"
    />
    <ManualView v-else-if="panel === 'manual'" initial-page="thanks" @close="back" />
    <div v-else-if="panel" class="overlay" @click="close" @keydown="trapTab">
      <div
        v-if="panel === 'load'"
        class="panel save-panel"
        role="dialog"
        aria-modal="true"
        aria-label="读档"
        @click.stop
      >
        <h2>读档<button v-focus class="close" @click="close">关闭</button></h2>
        <SaveLibrary :scenes="scenes" :load="onContinue" />
      </div>
      <div
        v-if="panel === 'extra'"
        class="panel extras-panel"
        role="dialog"
        aria-modal="true"
        aria-label="追加短篇"
        @click.stop
      >
        <h2>追加短篇<button class="close" @click="close">关闭</button></h2>
        <div class="exlist">
          <section v-for="book in extraSeries" :key="book.edition" :aria-labelledby="'extra-' + book.edition">
            <div class="extra-edition">{{ book.edition }} 特典</div>
            <h3 :id="'extra-' + book.edition">{{ book.title }}</h3>
            <button
              v-for="item in book.chapters"
              :key="item.scene"
              :data-scene="item.scene"
              :aria-label="item.title"
              v-focus="item === extraSeries[0].chapters[0]"
              @click="onExtra(item.scene)"
            >
              <span>{{ item.title.split("　")[0] }}</span>{{ item.title.split("　")[1] }}
            </button>
          </section>
        </div>
      </div>
      <div
        v-if="panel === 'chapter'"
        class="panel"
        role="dialog"
        aria-modal="true"
        aria-label="章节选择"
        @click.stop
      >
        <h2>章节选择<button class="close" @click="close">关闭</button></h2>
        <div class="chapter-options">
          <button v-focus aria-label="IC 篇" @click="onChapter('1001')" @pointerenter="onPrepare('1001')">
            -introductory chapter-
          </button>
          <button
            aria-label="CC 篇"
            @click="onChapter('2001')"
            @pointerenter="onPrepare('2001')"
            @focus="onPrepare('2001')"
          >
            -closing chapter-
          </button>
          <button
            aria-label="Coda 篇"
            @click="onChapter('3001')"
            @pointerenter="onPrepare('3001')"
            @focus="onPrepare('3001')"
          >
            -coda-
          </button>
        </div>
      </div>
    </div>
  </div>
</template>
