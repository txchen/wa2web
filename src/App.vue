<script setup lang="ts">
import { onMounted, onUnmounted, watch, watchEffect, shallowRef, ref, onErrorCaptured, nextTick } from "vue";
import { getInputPrefs, saveInputPrefs } from "./input/input";
import Controls from "./output/ui/Controls.vue";
import BootScreen from "./output/ui/BootScreen.vue";
import { selectMovieVariants } from "./output/video/hls";
import { loadManifest, movieUrl, type Manifest } from "./output/io/manifest";
import { installHostBridge } from "./output/io/hostBridge";
import { SceneLibrary } from "./output/io/scenes";
import { clearPendingChoice, pendingChoice, type PendingChoice } from "./output/io/pendingChoice";
import { permitsPreload, watchPreload } from "./output/video/lookahead";
import { audio } from "./output/audio/audio";
import {
  loadSettings,
  readAuto,
  rememberTab,
  resumeTab,
  saveSettings,
  type Settings,
} from "./output/io/store";
import GameView from "./output/ui/GameView.vue";
import { legacyScene, readerScene, setReaderScene } from "./input/browserBack";
import Title from "./output/ui/Title.vue";
import SettingsPanel from "./output/ui/Overlays.vue";
import ManualView from "./output/ui/ManualView.vue";
import Gallery from "./output/ui/Gallery.vue";

const screen = ref<"boot" | "title" | "game">("boot");
const manifest = shallowRef<Manifest | null>(null);
const settings = shallowRef(loadSettings());
const start = shallowRef<{
  replay?: boolean;
  selection?: PendingChoice;
  prepared?: SceneLibrary;
  session: number;
  scene: string;
  idx: number;
  blob?: import("./output/io/store").SaveBlob | null;
} | null>(null);

let titleLibrary: SceneLibrary | undefined;
function prepare(id: string) {
  if (!manifest.value || !permitsPreload() || document.querySelector(".startup video")) return;
  const library = (titleLibrary ??= new SceneLibrary(manifest.value));
  library.prepare(id);
}
watch(screen, (page, _, cleanup) => {
  if (page === "title") cleanup(watchPreload(() => titleLibrary?.cancelPending()));
});
onUnmounted(() => titleLibrary?.cancelPending());
const overlay = ref<"gallery" | "settings" | "manual" | null>(null);
let trigger: HTMLElement | null;
function openOverlay(name: NonNullable<typeof overlay.value>) {
  trigger = document.activeElement as HTMLElement | null;
  overlay.value = name;
}
function closeOverlay() {
  overlay.value = null;
  nextTick(() => {
    if (trigger?.isConnected) trigger.focus();
    else document.querySelector<HTMLButtonElement>('.title-item[aria-label="回想"]')?.focus();
  });
}
const failed = ref(false);
onErrorCaptured((err) => {
  if (screen.value !== "game" || failed.value) return;
  console.error(err);
  failed.value = true;
  return false;
});
function reload() {
  window.location.reload();
}
const game = shallowRef<InstanceType<typeof GameView>>();
const dirty = ref(false),
  inputDirty = ref(false);
function retry() {
  if (dirty.value) changeSettings(settings.value);
  if (inputDirty.value) inputDirty.value = !saveInputPrefs(getInputPrefs());
}
function changeSettings(next: Settings) {
  settings.value = next;
  dirty.value = !saveSettings(next);
}
const bootErr = ref<string | null>(null);
const bootTick = ref(0);
watchEffect((cleanup) => {
  if (!bootErr.value || manifest.value || bootTick.value !== 0) return;
  const resume = () => {
    if (navigator.onLine !== false) bootTick.value = 1;
  };
  const timer = setTimeout(resume, 4000);
  window.addEventListener("online", resume, { once: true });
  cleanup(() => {
    clearTimeout(timer);
    window.removeEventListener("online", resume);
  });
});
watch(
  bootTick,
  (_, __, cleanup) => {
    let live = true;
    cleanup(() => {
      live = false;
    });
    bootErr.value = null;
    loadManifest()
      .then((m) => {
        if (!live) return;
        selectMovieVariants(m.movies, document.createElement("video"));
        manifest.value = m;
        installHostBridge(m);
        // A fresh navigation to the same address may copy history.state.
        // Only session restoration and browser traversal resume the reader.
        const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
        const hs =
          legacyScene() ?? (nav?.type === "reload" || nav?.type === "back_forward" ? readerScene() : null);
        if (hs && /^[1235]\d{3}(?:_\d+)*$/.test(hs) && m.scripts.root.includes(hs)) {
          const resume = resumeTab(hs);
          begin(hs, resume?.idx, resume, pendingChoice(m, resume));
        } else {
          clearPendingChoice();
          setReaderScene(null);
          screen.value = "title";
        }
      })
      .catch((e: unknown) => {
        if (!live) return;
        bootErr.value = e instanceof Error ? e.message : String(e);
        screen.value = "title";
      });
  },
  { immediate: true },
);
watchEffect(() => {
  const { bgm, se, voice, voiceMix } = settings.value;
  audio.volumes = { bgm, se, voice };
  audio.configureVoices(manifest.value?.sound.voiceRoles, voiceMix);
  audio.applyVolumes();
});
// battery: pause the audio graph while the tab is hidden
onMounted(() => {
  let parked = false;
  const onVis = () => {
    if (parked || document.hidden) audio.suspend();
    else audio.resume();
  };
  const hide = () => {
    parked = true;
    onVis();
  };
  const show = () => {
    parked = false;
    onVis();
  };
  const onStorageChange = (event: Event) => {
    const detail = (event as CustomEvent<{ kind?: string }>).detail;
    if (detail?.kind === "import") {
      settings.value = loadSettings();
      dirty.value = inputDirty.value = false;
    }
  };
  window.addEventListener("pagehide", hide);
  window.addEventListener("pageshow", show);
  window.addEventListener("wa2:storage-change", onStorageChange);
  document.addEventListener("visibilitychange", onVis);
  // A restored tab may have been opened without a user gesture.
  const unlock = () => {
    if (!parked) audio.resume();
  };
  document.addEventListener("pointerup", unlock, true);
  document.addEventListener("keydown", unlock, true);
  onUnmounted(() => {
    document.removeEventListener("visibilitychange", onVis);
    window.removeEventListener("pagehide", hide);
    window.removeEventListener("pageshow", show);
    window.removeEventListener("wa2:storage-change", onStorageChange);
    document.removeEventListener("pointerup", unlock, true);
    document.removeEventListener("keydown", unlock, true);
  });
});

function begin(
  scene: string,
  idx = 0,
  blob?: import("./output/io/store").SaveBlob | null,
  selection?: PendingChoice,
) {
  audio.ensure();
  audio.resume();
  if (!selection) clearPendingChoice();
  setReaderScene(scene);
  const prepared = titleLibrary;
  titleLibrary = undefined;

  start.value = { scene, idx, blob, prepared, selection, session: (start.value?.session ?? 0) + 1 };
  screen.value = "game";
}
const returnScene = ref("");
function replay(scene: string) {
  overlay.value = null;
  audio.ensure();
  audio.resume();
  start.value = { scene, idx: 0, replay: true, session: (start.value?.session ?? 0) + 1 };
  screen.value = "game";
}
function resumeAuto() {
  const s = readAuto();
  if (s) begin(s.scene, s.idx, s);
}
function exit() {
  failed.value = false;
  if (start.value?.replay && screen.value === "game") {
    returnScene.value = start.value.scene;
    screen.value = "title";
    overlay.value = "gallery";
    return;
  }
  clearPendingChoice();
  rememberTab(null);
  setReaderScene(null);
  screen.value = "title";
}
// Old bookmarks remain valid. Adjacent legacy entries can have the
// same visible address after the incoming fragment has been consumed.
watch(manifest, (manifest, _, cleanup) => {
  if (!manifest) return;
  const navigate = (event: Event) => {
    const id = event.type === "hashchange" ? legacyScene() : (event as CustomEvent).detail;
    if (id === null) return exit();
    if (typeof id !== "string") return;
    if (manifest.scripts.root.includes(id)) begin(id);
    else setReaderScene(readerScene());
  };
  window.addEventListener("hashchange", navigate);
  window.addEventListener("wa2-traverse", navigate);
  cleanup(() => {
    window.removeEventListener("hashchange", navigate);
    window.removeEventListener("wa2-traverse", navigate);
  });
});
</script>

<template>
  <Controls>
    <div v-if="bootErr && !manifest" class="overlay">
      <div class="panel" role="alertdialog" aria-modal="true" aria-label="载入失败">
        <h2>载入失败</h2>
        <p class="dim">{{ bootErr }}</p>
        <div class="row"><button v-focus @click="bootTick++">重试</button></div>
      </div>
    </div>
    <BootScreen v-else-if="screen === 'boot' || !manifest" />
    <div v-else class="app">
      <Title
        v-if="screen === 'title'"
        :scenes="manifest.scripts.root"
        :startup="movieUrl(manifest, 0)"
        :first-visit="!start"
        @prepare="prepare"
        @new="begin('1001')"
        @continue="(s) => begin(s.scene, s.idx, s)"
        @chapter="begin"
        @gallery="
          returnScene = '';
          openOverlay('gallery');
        "
        @extra="begin"
        @auto="resumeAuto"
        @settings="openOverlay('settings')"
        @manual="openOverlay('manual')"
      />
      <div v-else-if="failed" class="overlay">
        <div class="panel">
          <h2>画面出现异常，请重新载入</h2>
          <div class="row">
            <button @click="exit">返回标题</button><button @click="reload">刷新页面</button>
          </div>
        </div>
      </div>
      <GameView
        ref="game"
        v-else-if="start"
        :key="start.session"
        :prepared="start.prepared"
        :manifest="manifest"
        :replay="start.replay"
        :start-scene="start.scene"
        :start-idx="start.idx"
        :start-blob="start.blob"
        :start-selection="start.selection"
        :settings="settings"
        @exit="exit"
        @settings="openOverlay('settings')"
      />
      <Gallery
        v-if="overlay === 'gallery'"
        :return-scene="returnScene"
        @replay="replay"
        :manifest="manifest"
        @close="closeOverlay"
        @extra="
          (scene) => {
            overlay = null;
            begin(scene);
          }
        "
      />
      <SettingsPanel
        :snapshot="game?.preview()"
        :dirty="dirty"
        :input-dirty="inputDirty"
        @input-result="inputDirty = !$event"
        @retry="retry"
        v-if="overlay === 'settings'"
        :manifest="manifest"
        :settings="settings"
        @change="changeSettings"
        @close="closeOverlay"
      />
      <div class="write-error" role="alert" v-if="(dirty || inputDirty) && !overlay">
        设置未保存 <button @click="retry">重试</button>
      </div>
      <ManualView v-if="overlay === 'manual'" @close="closeOverlay" />
    </div>
  </Controls>
</template>
