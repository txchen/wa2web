<script setup lang="ts">
import { ref, computed, shallowRef, watchPostEffect, nextTick } from "vue";
import SaveDialog from "./SaveDialog.vue";
import type { LibraryProps } from "./saveLibraryProps";
import { readQuick } from "../io/store";
import ControlsButton from "./ControlsButton.vue";
import { trapTab } from "../../input/focus";
import { useInputPrefs } from "./useInputPrefs";

import "./reading-menu.css";

const titles = { save: "存档", load: "读档", journey: "路线图" };
type Page = keyof typeof titles;
type MenuEntry = "menu" | Page;
interface Props extends LibraryProps {
  entry: MenuEntry;
  close: () => void;
  quick: (action: "save" | "load") => void;
  log: () => void;
  settings: () => void;
  exit: () => void;
  isFs: boolean;
}

const props = defineProps<Props>();
const prefs = useInputPrefs();
const keys = computed(() => prefs.value.keys);
const page = ref<Page | null>(props.entry === "menu" ? null : props.entry);
const hasQuick = ref(false);
const panel = shallowRef<HTMLDivElement>();
let origin: HTMLButtonElement | null = null;
function open(e: MouseEvent, target: Page) {
  origin = e.currentTarget as HTMLButtonElement;
  page.value = target;
}
function back() {
  if (props.entry !== "menu") return props.close();
  page.value = null;
  nextTick(() => origin?.focus({ preventScroll: true }));
}
const canFullscreen = document.fullscreenEnabled;
function fullscreen() {
  void (props.isFs ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(
    () => {},
  );
}
function refresh() {
  hasQuick.value = !!readQuick();
}
const library = computed(() => ({
  scenes: props.scenes,
  save: props.save,
  current: props.current,
  load: props.load,
}));
watchPostEffect((cleanup) => {
  if (page.value) {
    const escape = (e: KeyboardEvent) => {
      if (
        e.key !== "Escape" ||
        e.defaultPrevented ||
        e.isComposing ||
        document.querySelector(".controls-guide[open]")
      )
        return;
      e.preventDefault();
      back();
    };
    window.addEventListener("keydown", escape);
    cleanup(() => window.removeEventListener("keydown", escape));
    return;
  }
  // The reader's global bindings are suspended while dialogs are open.
  // Activate the corresponding menu control, including its disabled state.
  const shortcut = (e: KeyboardEvent) => {
    if (
      e.defaultPrevented ||
      e.repeat ||
      e.isComposing ||
      e.ctrlKey ||
      e.altKey ||
      e.metaKey ||
      document.querySelector(".overlay:not(.menu-overlay),dialog[open]")
    )
      return;
    const key = e.key.toLowerCase();
    const tool = key === keys.value.quickSave ? "qsave" : key === keys.value.quickLoad ? "qload" : null;
    if (!tool) return;
    e.preventDefault();
    panel.value?.querySelector<HTMLButtonElement>('[data-tool="' + tool + '"]')?.click();
  };
  refresh();
  window.addEventListener("storage", refresh);
  window.addEventListener("keydown", shortcut);
  cleanup(() => {
    window.removeEventListener("storage", refresh);
    window.removeEventListener("keydown", shortcut);
  });
});
</script>

<template>
  <div
    v-if="entry === 'menu'"
    class="overlay menu-overlay"
    :role="page ? undefined : 'dialog'"
    :aria-modal="page ? undefined : true"
    :aria-label="page ? undefined : '菜单'"
    @click="close"
    @keydown="!page && trapTab($event)"
  >
    <div ref="panel" class="panel reading-menu" :hidden="!!page" @click.stop>
      <div class="reading-emblem" aria-hidden="true" />
      <button class="resume" v-focus @click="close">继续</button>
      <div class="reading-pair save-quick">
        <button
          data-tool="qsave"
          :aria-keyshortcuts="keys.quickSave"
          @click="
            quick('save');
            refresh();
          "
        >
          快速存档<kbd aria-hidden="true">{{ keys.quickSave.toUpperCase() }}</kbd>
        </button>
        <button
          data-tool="qload"
          :aria-keyshortcuts="keys.quickLoad"
          :disabled="!hasQuick"
          @click="quick('load')"
        >
          快速读档<kbd aria-hidden="true">{{ keys.quickLoad.toUpperCase() }}</kbd>
        </button>
      </div>
      <div class="reading-pair">
        <button data-tool="save" @click="open($event, 'save')">存档</button
        ><button data-tool="load" @click="open($event, 'load')">读档</button>
      </div>
      <div class="reading-pair">
        <button @click="log">历史</button><button @click="open($event, 'journey')">路线图</button>
      </div>
      <div class="reading-pair">
        <button @click="settings">设定</button><ControlsButton />
        <button v-if="canFullscreen || isFs" @click="fullscreen">{{ isFs ? "退出全屏" : "全屏" }}</button>
        <button @click="exit">回到标题</button>
      </div>
    </div>
    <SaveDialog v-if="page" :mode="page" :title="titles[page]" :back="back" :library="library" />
  </div>
  <SaveDialog v-else-if="page" :mode="page" :title="titles[page]" :back="back" :library="library" />
</template>
