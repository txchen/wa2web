<script setup lang="ts">
import { shallowRef, triggerRef, computed, ref, watch, onMounted, onUnmounted } from "vue";
import ReadingMenu from "./ReadingMenu.vue";
import ReadingToolbar from "./ReadingToolbar.vue";
import { setReaderScene } from "../../input/browserBack";
import ReadingLayer from "./ReadingLayer.vue";
import HistoryPanel from "./HistoryPanel.vue";
import Calendar from "./Calendar.vue";
import { CalendarLayer } from "../video/calendarLayer";
import { usePortrait } from "./portrait";
import { useInputPrefs } from "./useInputPrefs";
import { bindController } from "../../input/controller";
import { bindGameKeys } from "../../input/bindings";
import type { Runner } from "../../core/runner";
import type { GameAction, Panel } from "../../core/actions";
import { GameSession } from "../../core/session";
import { SceneLibrary } from "../io/scenes";
import SceneStatus, { type SceneRequest } from "./SceneStatus.vue";
import StoryMovie from "./StoryMovie.vue";
import { useAutoRead } from "./useAutoRead";
import LoadIndicator from "./LoadIndicator.vue";
import { beginLoad, clearLoads, recentFailures } from "../io/loadStatus";
import { updateThumbnail } from "../io/thumbnails";
import { bindReading, markRead, hasRead } from "../io/reading";
import { audio } from "../audio/audio";
import { assetScope, sceneryPreview } from "../io/manifest";
import {
  entryPlate,
  indexedPlate,
  nextCalendar,
  permitsPreload,
  permitsConstrainedPreload,
  savedFrame,
} from "../video/lookahead";
import { readerPreload } from "../video/readerPreload";
import {
  FrameImages,
  cachedImage,
  getImage,
  interimPlate,
  preloadImage,
  prepareSavedFrame,
  prepareSavedPreview,
} from "../video/imageCache";
import { quickScenery, rememberQuickScenery } from "../video/quickScenery";
import { Stage } from "../video/stage";
import { bindGallery } from "../io/gallery";
import { paintExposure } from "../video/paintExposure";
import { InterludeLayer } from "../video/interlude";
import { captureSound, prepareRestore, restoreSound } from "../audio/sound";
import type { Manifest } from "../io/manifest";

import {
  gameFlags,
  progressSession,
  readAuto,
  readQuick,
  rememberTab,
  unlock,
  type SaveBlob,
  writeAuto,
  writeCheckpoint,
  writeQuick,
  writeSave,
  type Settings,
} from "../io/store";
import { noteChoice, noteSelection } from "../io/journey";
import { clearPendingChoice, rememberChoice, type PendingChoice } from "../io/pendingChoice";

interface Props {
  manifest: Manifest;
  prepared?: SceneLibrary;
  replay?: boolean;
  startScene: string;
  startIdx?: number;
  /** saved sprites/bg/filter state to restore on resume */
  startBlob?: SaveBlob | null;
  startSelection?: PendingChoice;
  settings: Settings;
  onExit: () => void;
  onSettings: () => void;
}

const W = 1280;
const H = 720;
/** render the canvas at device pixel ratio (capped) for crisp hi-DPI text */
const DPR = typeof window !== "undefined" ? Math.min(2, window.devicePixelRatio || 1) : 1;

const props = defineProps<Props>();
// A keyed GameView owns one raw session and one renderer for its entire lifetime.
// Only session notifications invalidate the template, never individual frame writes.
const { manifest } = props;
const profile = progressSession();
const canvasRef = shallowRef<HTMLCanvasElement | null>(null);
const readingRef = shallowRef<InstanceType<typeof ReadingLayer> | null>(null);
const buffering = ref<string | null>(null);
let renderer: Stage | null = null;
const frameImages = new FrameImages();
let firstRestore: { runner: Runner; local?: ReturnType<typeof quickScenery> | null } | undefined;
let redraw = true;
const motion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
const errors = ref<string[]>([]);
const stale = ref(false);
const staleMessage = "存档资料已在其他页面更换，请重新加载本页后再保存。";
function reload() {
  setReaderScene(null);
  location.reload();
}
const toast = ref<string | null>(null);
const isFs = ref(false);
const prefs = useInputPrefs();
const keys = computed(() => prefs.value.keys);
let pending: AbortController | null = null;
let restoringFrame: AbortController | undefined;
const library = props.prepared ?? new SceneLibrary(manifest);
const preload = readerPreload(
  manifest,
  library,
  (url) => {
    buffering.value = url;
  },
  () => {
    const stage = renderer;
    return !!stage && !redraw && !stage.loadingPlate && !stage.loadingLayers;
  },
);
const { chapter, movieHandoff } = preload;
const request = shallowRef<SceneRequest | null>(null);
let interlude: InterludeLayer | CalendarLayer | null = null;
let blurFrame = 0;
function createSession(): GameSession {
  let prepared: ReturnType<typeof prepareRestore>;
  let first: string | undefined;
  let warmWait: ((elapsed: number) => void) | undefined;
  const currentProfile = () => {
    stale.value = profile < 0 || profile !== progressSession();
    return !stale.value;
  };
  const canWarm = (): boolean => !game.skip && !game.panel;
  const game: GameSession = new GameSession(
    {
      manifest,
      returnSites: __RETURN_SITES__,
      now: () => new Date().toISOString(),
      changed: () => {
        redraw = true;
        triggerRef(state);
      },
      toast: (message, error) => {
        if (error) {
          if (!stale.value && !errors.value.includes(message)) errors.value.push(message);
        } else toast.value = message;
      },
      exit: () => props.onExit(),
      closeMenu: () => {
        cancelAnimationFrame(blurFrame);
        blurFrame = requestAnimationFrame(() => {
          // Space should advance rather than activate the old menu button.
          const el = document.activeElement;
          if (el instanceof HTMLButtonElement && !el.closest(".overlay, dialog")) el.blur();
        });
      },
      reading: () => readingRef.value,
      weather: (r) => renderer?.weatherSnapshot(r) ?? r.weather,
      playback: audio,
      captureSound,
      restoreSound: (state) => {
        restoreSound(state, prepared);
        prepared = undefined;
      },
      leaveVoice: () => audio.leaveVoiceLine(),
      voicePlaying: (url) => audio.voicePlaying(url),
      voiceBusy: (channel) => audio.voiceBusy(channel),
      effectBusy: (channel) => audio.effectBusy(channel),
      flags: gameFlags,
      singleScene: props.replay,
      hasRead,
      cancelMovieHandoff: () => {
        movieHandoff.cancel();
        buffering.value = null;
      },
      ...(props.replay
        ? {}
        : {
            unlock: (flags) => unlock(flags, profile),
            markRead,
            noteChoice: (save) => (currentProfile() ? noteChoice(save) : undefined),
            noteSelection: (route, save, choice) => {
              if (currentProfile()) noteSelection(route, save, choice);
            },
            rememberChoice: (save, trail) => currentProfile() && rememberChoice(manifest, save, trail),
            clearChoice: clearPendingChoice,
            autosave: (save, preserve) => {
              if (!currentProfile()) return false;
              setReaderScene(save.scene);
              return writeAuto(save, preserve);
            },
            updateOffset: (previous, next) =>
              readAuto()?.at !== previous.at || (currentProfile() && writeAuto(next)),
            save: (slot, point) => {
              if (!currentProfile()) throw new Error(staleMessage);
              if (!writeSave(slot, point)) return false;
              updateThumbnail(
                slot,
                point.at,
                renderer?.frameReady && !renderer.loadingLayers && !renderer.loadingPlate
                  ? canvasRef.value
                  : null,
              );
              return true;
            },
            readQuick,
            checkpoint: (point) => currentProfile() && writeCheckpoint(point),
            writeQuick: (point) => {
              if (!currentProfile() || !writeQuick(point)) return false;
              rememberQuickScenery(manifest, point);
              return true;
            },
          }),
      async loadScene(id, blob, transition) {
        preload.enter(id, !!blob);
        pending?.abort();
        restoringFrame?.abort();
        const controller = (pending = new AbortController());
        request.value = null;
        const sceneLoad = beginLoad("script", id);
        // Keep the previous frame readable on short transitions. Only a
        // sustained stall needs a modal dialog with an exit action.
        const slow = setTimeout(() => {
          request.value = { id };
        }, 2500);
        const timeout = setTimeout(() => controller.abort(), 15000);
        const clear = () => {
          clearTimeout(slow);
          clearTimeout(timeout);
          sceneLoad.finish();
        };
        controller.signal.addEventListener("abort", clear, { once: true });
        try {
          const pendingData = library.load(id, controller.signal);
          first = !blob
            ? indexedPlate(
                manifest,
                { scene: id, label: transition?.label, idx: transition?.idx },
                game.reduced,
              )
            : undefined;
          if (first && canWarm()) chapter.entry(id, first);
          const restoring = blob?.route && !transition && permitsPreload();
          prepared = restoring ? prepareRestore(blob.sound, controller.signal) : undefined;
          const saved = blob?.route && !transition ? savedFrame(manifest, blob) : undefined;
          const frame = restoring ? saved : undefined;
          if (saved?.size) frameImages.discardExcept(saved);
          if (saved?.size) restoringFrame = controller;
          if (frame?.size) prepareSavedFrame(frame, controller.signal);
          // Fetch the matching thumbnail alongside the script, never ahead of
          // the player's choice. A 3G entry preview already serves this role.
          const compactRestore = saved?.size && manifest.savePreviews && permitsConstrainedPreload();
          if (saved && compactRestore) void prepareSavedPreview(saved, controller.signal);
          const preview = saved && blob && sceneryPreview(manifest, id, blob.bg ?? blob.bgStems?.[0] ?? "");
          const cold =
            preview &&
            saved?.has(preview.original) &&
            !cachedImage(preview.original) &&
            !cachedImage(preview.url);
          if (
            cold &&
            preview.original !== preview.url &&
            (restoring || (compactRestore && !manifest.losslessPlates?.includes(preview.original)))
          )
            preloadImage(preview.url, controller.signal, "chapter");
          // A usable script is sufficient to resume reading. The stage
          // adopts the outstanding image transfers on its first frame.
          const data = await pendingData;
          controller.signal.throwIfAborted();
          return data;
        } finally {
          clear();
        }
      },
      sceneReady(data, runner, blob) {
        const { id, program } = data;
        pending = null;
        interlude?.dispose();
        interlude = null;
        firstRestore = blob?.route ? { runner } : undefined;
        library.commit(data);
        if (!blob && !first && canWarm())
          chapter.entry(id, entryPlate(manifest, { scene: id, idx: runner.idx }, program, game.reduced));
        document.title = `${id < "2001" ? "IC 章" : id < "3001" ? "CC 章" : id < "5000" ? "Coda 章" : "追加小说"} · WHITE ALBUM 2 ～closing chapter～`;
        request.value = null;
      },
      sceneFailed(id, error, invalidSave, retry) {
        const timedOut = !!pending?.signal.aborted;
        pending?.abort();
        pending = null;
        chapter.cancel();
        console.warn("Scene load failed", id, error);
        request.value =
          invalidSave && !timedOut
            ? { id, invalidSave }
            : { id, offline: !navigator.onLine, timedOut, retry };
      },

      waitStarted(runner, wait) {
        const { step } = wait;
        warmWait = preload.duringWait(game, runner, wait);
        if (step.calendar) {
          interlude = frameImages.include(() => new CalendarLayer(step.calendar!));
        } else if (step.card !== undefined) {
          interlude = frameImages.include(
            () => new InterludeLayer(step.card!, manifest, assetScope(manifest, runner.scene)),
          );
        }
      },
      waitFrame(wait, ms) {
        warmWait?.(wait.elapsed);
        if (interlude?.advance(ms) !== undefined) preload.releaseLogo();
      },
      waitEnded(runner, { step, chapterPause }, tapped) {
        warmWait = undefined;
        if (tapped && (interlude || chapterPause)) preload.releaseLogo();
        interlude?.dispose();
        interlude = null;
        if (tapped && (step.actor || step.plate || renderer?.loadingPlate))
          renderer?.finishTransition(runner);
      },
    },
    props.settings,
  );
  game.reduced = !!motion?.matches;
  return game;
}
const session = createSession();
const state = shallowRef(session);
watch(
  () => props.settings,
  (settings) => {
    session.settings = settings;
  },
);
const dispatch = (action: GameAction) => {
  if (props.replay) {
    if (action.type === "openPanel" && action.panel !== "history") return props.onExit();
    if (action.type === "quickSave" || action.type === "quickLoad") return;
  }
  return session.dispatch(action);
};
const panel = computed(() => state.value.panel);
const menuEntry = computed(() => (panel.value && panel.value !== "history" ? panel.value : null));
const backlog = computed(() => (panel.value === "history" ? session.log.slice(-200).reverse() : null));
const dateScene = computed(() => state.value.runner?.scene ?? props.startScene);
const {
  sample,
  field,
  active: portrait,
} = usePortrait(canvasRef, () => !state.value.hidden && dateScene.value < "5000" && !state.value.movie);
const onMovieBuffered = (ready: boolean, remainingMs?: number) =>
  preload.buffered(session, ready, remainingMs);
function draw() {
  const cv = canvasRef.value;
  const runner = session.runner;
  if (!cv || !runner || pending) return;
  if (!redraw && session.wait === null && !renderer?.needsRedraw && !interlude) return;
  const ctx = cv.getContext("2d");
  if (!ctx) return;
  redraw = false;
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  ctx.save();
  const ascp = assetScope(manifest, runner.scene);
  const stage = (renderer ??= new Stage());
  const bgUrls = frameImages.draw(() => {
    const bgUrls = stage.draw(
      ctx,
      runner,
      manifest,
      ascp,
      !session.reduced && !session.skip,
      session.stageTime,
    );
    if (firstRestore?.runner === runner) {
      if (stage.frameReady) firstRestore = undefined;
      else {
        // During a normal transition keep the outgoing frame. A slot load
        // can come from a completely different route: never leave those
        // characters behind the new dialogue when one transfer stalls.
        ctx.clearRect(0, 0, W, H);
        const preview = sceneryPreview(manifest, runner.scene, runner.bg ?? runner.bgStems?.[0] ?? "");
        if (preview && preview.original === bgUrls[0]) {
          const restore = firstRestore;
          const ready =
            cachedImage(preview.original) ||
            cachedImage(preview.url) ||
            (preview.url !== preview.original &&
              (permitsPreload() || permitsConstrainedPreload()) &&
              (manifest.losslessPlates?.includes(preview.original)
                ? interimPlate(preview.original)
                : getImage(preview.url)));
          if (!ready && restore.local === undefined) restore.local = quickScenery(preview.original) ?? null;
          const plate = ready || (restore.local?.original === preview.original && restore.local.canvas);
          if (plate) {
            ctx.drawImage(plate, 0, 0, W, H);
            paintExposure(ctx, runner.light(!session.reduced && !session.skip));
          }
        }
      }
    }
    interlude?.draw(ctx);
    return bgUrls;
  });
  const [dx, dy] = stage.messageOffset;
  const surface = cv.parentElement!;
  if (dx || dy) {
    // The canvas uses object-fit:contain. The reading layer also covers
    // the letterbox, so its own width is not the coordinate scale.
    const scale = Math.min(cv.clientWidth / W, cv.clientHeight / H);
    surface.style.setProperty("--shake-offset", dx * scale + "px " + dy * scale + "px");
  } else if (surface.style.getPropertyValue("--shake-offset")) {
    surface.style.removeProperty("--shake-offset");
  }
  // text box and choice controls live in a separate, resolution-independent layer.
  const choices = session.choices;
  ctx.restore();
  sample();
  // test hook: lets the headless acceptance run detect and click choices
  (window as unknown as { __wa2?: unknown }).__wa2 = {
    options: choices.map((c) => c.text),
    choices: choices.length,
    get rects() {
      return readingRef.value?.rects() ?? [];
    },
    get hover() {
      return choices.length ? session.selected : -1;
    },
    scene: runner.scene,
    get deadline() {
      return runner.dialogueDeadline;
    },
    get clockMs() {
      return runner.clockMs;
    },
    get layerMs() {
      return runner.layerMs;
    },
    get truncated() {
      return readingRef.value?.hasMore() ?? false;
    },
    line: session.line?.excerpt.slice(0, 16) ?? null,
    paragraph: runner.paragraph,
    paragraphs: runner.paragraphs,
    get reveal() {
      return Math.floor(session.reveal);
    },
    textLen: session.line?.textLen ?? 0,
    get movie() {
      const mp = session.movie;
      return mp ? [session.movieIndex, mp.length] : null;
    },
    bg: runner.bg,
    stems: runner.bgStems,
    bgUrls,
    ascp,
    get voice() {
      return audio.lastVoice;
    },
    get voicePlays() {
      return audio.voicePlays;
    },
    get sePlays() {
      return audio.sePlays;
    },
    get idx() {
      return session.runner?.idx ?? -1;
    },
    get startIdx() {
      return props.startIdx;
    },
    get sprCount() {
      return Object.keys(session.runner?.sprites ?? {}).length;
    },
    get sprKeys() {
      return Object.keys(session.runner?.sprites ?? {});
    },
    get evs() {
      return (session.runner?.events ?? []).slice(0, 5).map((e) => e.t);
    },
    get bgFading() {
      return stage.fading;
    },
    get choiceFading() {
      return readingRef.value?.fading() ?? false;
    },
    get audioState() {
      return audio.state();
    },
  };
}
function startLoop() {
  let raf = 0;
  let last = performance.now();
  const cv = canvasRef.value;
  const resetTime = () => {
    // A suspended tab can receive no wait frames at all while hidden.
    // Resume both the stage and a pending scripted fade from this point.
    last = performance.now();
    redraw = true;
  };
  document.addEventListener("visibilitychange", resetTime);
  const restored = () => {
    renderer?.restoreSurface();
    resetTime();
  };
  cv?.addEventListener("contextrestored", restored);
  const tick = (now: number) => {
    const dt = Math.max(0, now - last);
    last = now;
    const stage = renderer;
    const pendingArt = stage?.loadingLayers || stage?.loadingPlate;
    const paused =
      session.loading ||
      document.hidden ||
      !!session.panel ||
      !!document.querySelector(".overlay,dialog[open],.topbar:focus-within");
    if (!document.hidden) {
      const before = session.stageTime;
      session.tick(dt, {
        paused,
        readingBlocked: !!document.querySelector(".overlay,dialog[open],.topbar:focus-within"),
        ensemblePending: audio.waitingForEnsemble,
        concertPending: audio.waitingForConcert,
        animateLayers: !!stage?.hasLayers && !redraw,
      });
      if (session.line) readingRef.value?.reveal(Math.floor(session.reveal));
      if (!paused) readingRef.value?.tickWindow(session.stageTime - before);
    }
    if (!paused || pendingArt || redraw) draw();
    raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);
  return () => {
    cancelAnimationFrame(raf);
    document.removeEventListener("visibilitychange", resetTime);
    cv?.removeEventListener("contextrestored", restored);
  };
}
const saveTab = () => {
  if (props.replay) return;
  const saved = session.suspend();
  rememberTab(profile >= 0 && profile === progressSession() ? saved : null);
};
const background = () => {
  if (document.hidden) saveTab();
};
const changed = () => dispatch({ type: "reducedMotion", enabled: motion.matches });
const onFs = () => {
  isFs.value = Boolean(document.fullscreenElement);
};
const debug = window as Window & {
  __wa2Load?: unknown;
  __wa2Audio?: unknown;
  __wa2?: unknown;
  __wa2LoadFailures?: typeof recentFailures;
};
onMounted(() => {
  onUnmounted(bindGallery(props.replay ? null : profile));
  onUnmounted(bindReading(profile));
  onUnmounted(bindGameKeys(session, dispatch));
  onUnmounted(bindController(session, dispatch));
  onUnmounted(startLoop());
  onUnmounted(preload.watchNetwork(session));
  motion?.addEventListener("change", changed);
  document.addEventListener("fullscreenchange", onFs);
  document.addEventListener("visibilitychange", background);
  window.addEventListener("pagehide", saveTab);
  debug.__wa2Load = (id: string) => session.start(id);
  debug.__wa2Audio = audio;
  debug.__wa2LoadFailures = recentFailures;
  if (!audio.ensure()) toast.value = "当前浏览器不支持 Web Audio，剧情将静音播放";
  void session.start(props.startScene, props.startBlob, props.startSelection);
});
onUnmounted(() => {
  cancelAnimationFrame(blurFrame);
  motion?.removeEventListener("change", changed);
  document.removeEventListener("fullscreenchange", onFs);
  document.removeEventListener("visibilitychange", background);
  window.removeEventListener("pagehide", saveTab);
  delete debug.__wa2Load;
  delete debug.__wa2Audio;
  delete debug.__wa2;
  delete debug.__wa2LoadFailures;
  session.cancel();
  preload.cancel();
  frameImages.discardExcept();
  renderer?.dispose();
  interlude?.dispose();
  clearLoads();
  pending?.abort();
  restoringFrame?.abort();
  audio.stopAll();

  audio.setBgmDuck(false);
});
const dateHint = computed(() =>
  state.value.wait && session.runner ? nextCalendar(session.runner) : undefined,
);
const skip = computed(() => state.value.skip);
const reduced = computed(() => state.value.reduced);
watch(
  [dateScene, dateHint, skip, reduced, panel],
  (_, __, cleanup) => {
    const stop = preload.calendar(session, dateHint.value);
    if (stop) cleanup(stop);
  },
  { flush: "post" },
);
watch(
  [
    () => state.value.line,
    skip,
    panel,
    () => state.value.hidden,
    reduced,
    () => props.settings.timedDialogue,
  ],
  (_, __, cleanup) => {
    const stop = preload.reading(session);
    if (stop) cleanup(stop);
  },
  { flush: "post" },
);
watch(toast, (message, _, cleanup) => {
  if (!message) return;
  const timer = setTimeout(() => {
    toast.value = null;
  }, 3000);
  cleanup(() => clearTimeout(timer));
});
const openMenu = (panel: Panel = "menu") => dispatch({ type: "openPanel", panel });
const closeMenu = () => dispatch({ type: "closePanel" });
const quick = (mode: "save" | "load") => dispatch({ type: mode === "save" ? "quickSave" : "quickLoad" });
useAutoRead(
  () =>
    state.value.auto &&
    !session.hidden &&
    !session.panel &&
    !request.value &&
    !session.movie &&
    !session.endCard,
);
const videoUrl = computed(() => state.value.movie?.[session.movieIndex] ?? null);
const movieSource = computed(() => videoUrl.value ?? buffering.value);
watch(videoUrl, (url) => audio.setBgmDuck(url !== null));
// Don't park focus on the button: Space must keep advancing lines.
function tool(e: MouseEvent, type: "quickSave" | "quickLoad" | "toggleAuto" | "toggleSkip" | "toggleHide") {
  (e.currentTarget as HTMLButtonElement).blur();
  dispatch({ type });
}
defineExpose({
  preview() {
    const stage = canvasRef.value?.parentElement;
    const frame = stage?.querySelector<HTMLElement>(".dialogue.revealed:not(.window-only)");
    return {
      canvas: canvasRef.value,
      novel: !!stage?.querySelector(".novel-page"),
      frame,
      scroll: frame?.querySelector(".dialogue-body")?.scrollTop ?? 0,
    };
  },
});
</script>

<template>
  <div class="stage">
    <SceneStatus v-if="request" :request="request" :exit="onExit" />
    <aside class="notices">
      <div v-if="stale" role="alert" class="load-row">
        {{ staleMessage }}<button @click="reload">重新加载</button>
      </div>
      <LoadIndicator :hidden="!!request || !!menuEntry || !!backlog || !!state.endCard || skip" />
      <div v-for="message in errors" :key="message" role="alert" class="load-row">
        {{ message }}<button @click="errors.splice(errors.indexOf(message), 1)">关闭</button>
      </div>
      <div v-if="toast && !backlog" role="status" class="toast load-row">{{ toast }}</div>
    </aside>
    <canvas
      ref="canvasRef"
      :width="W * DPR"
      :height="H * DPR"
      role="img"
      :aria-label="'游戏画面：点击或按空格继续，↑↓ 选择分支，' + keys.log.toUpperCase() + ' 打开历史'"
    />
    <canvas v-if="portrait" ref="field" width="10" height="6" class="portrait-field" aria-hidden="true" />
    <ReadingLayer
      ref="readingRef"
      :dispatch="dispatch"
      :interruptible="state.auto || skip"
      :can-replay="!!state.sound.voice0?.url"
      @read-offset="
        (line, offset) => {
          if (line === session.line) dispatch({ type: 'readOffset', offset });
        }
      "
      :held="state.held"
      :animated="!reduced && !skip && !state.line?.skipped"
      :line="state.line"
      :choices="state.choices"
      :rows="state.rows"
      :selected="state.selected"
      :typography="settings"
      :hidden="state.hidden"
      :blocked="!!request || !!menuEntry || !!backlog || !!videoUrl || !!state.endCard"
    />
    <StoryMovie
      v-if="movieSource"
      :key="movieSource"
      :src="movieSource"
      :inactive="!videoUrl"
      @buffered="onMovieBuffered"
      @finish="dispatch({ type: 'movieEnded' })"
    />
    <div class="mode-badge" v-if="(state.auto || skip) && !state.hidden && !menuEntry && !backlog">
      {{ skip ? "跳过中 · " + (settings.skipUnread ? "全部" : "既读") : "自动中" }}
    </div>
    <button v-if="replay" class="replay-exit" @click="onExit">场景回放 · 返回回想</button>
    <ReadingToolbar
      v-else
      :hidden="state.hidden || !!menuEntry || !!backlog || !!state.endCard || !!interlude || !!videoUrl"
      :dialogue="!!(state.line || state.held) && !state.choices.length"
      :mode="state.auto ? '自动' : skip ? '跳过' : undefined"
      v-slot="{ wide }"
    >
      <template v-if="wide">
        <button
          data-tool="qsave"
          aria-label="快速存档"
          :title="'快速存档 (' + keys.quickSave.toUpperCase() + ')'"
          @click="tool($event, 'quickSave')"
        >
          <span>快存</span>
        </button>
        <button
          data-tool="qload"
          aria-label="快速读档"
          :title="'快速读档 (' + keys.quickLoad.toUpperCase() + ')'"
          @click="tool($event, 'quickLoad')"
        >
          <span>快读</span>
        </button>
        <button data-tool="menu" aria-label="菜单" title="菜单 (Esc)" @click="openMenu()">
          <span>菜单</span>
        </button>
        <button data-tool="save" aria-label="存档" title="存档" @click="openMenu('save')">
          <span>存档</span>
        </button>
        <button data-tool="load" aria-label="读档" title="读档" @click="openMenu('load')">
          <span>读档</span>
        </button>
      </template>
      <button
        data-tool="history"
        :title="'历史 (' + keys.log.toUpperCase() + ')'"
        aria-label="阅读历史"
        @click="openMenu('history')"
      >
        <span>历史</span>
      </button>
      <button
        data-tool="auto"
        aria-label="自动"
        :title="'自动 (' + keys.auto.toUpperCase() + ')'"
        :disabled="!!state.choices.length"
        :class="state.auto ? 'on' : undefined"
        :aria-pressed="state.auto"
        @click="tool($event, 'toggleAuto')"
      >
        <span>自动</span>
      </button>
      <button
        data-tool="skip"
        aria-label="跳过"
        :title="'跳过 (' + keys.skip.toUpperCase() + ')'"
        :disabled="!!state.choices.length"
        :class="skip ? 'on' : undefined"
        :aria-pressed="skip"
        @click="tool($event, 'toggleSkip')"
      >
        <span>跳过</span>
      </button>
      <button
        data-tool="hide"
        :title="'隐藏对话 (' + keys.hide.toUpperCase() + ')'"
        aria-label="隐藏对话"
        :disabled="!state.line"
        @click="tool($event, 'toggleHide')"
      >
        <span>隐藏</span>
      </button>
      <button v-if="!wide" data-tool="menu" aria-label="菜单" title="菜单 (Esc)" @click="openMenu()">
        <span>菜单</span>
      </button>
    </ReadingToolbar>
    <ReadingMenu
      v-if="menuEntry"
      :entry="menuEntry"
      :close="closeMenu"
      :scenes="manifest.scripts.root"
      :current="state.currentStop"
      :save="(slot) => dispatch({ type: 'save', slot }) === true"
      :load="(blob) => dispatch({ type: 'restoreSave', blob })"
      :quick="quick"
      :settings="onSettings"
      :exit="onExit"
      :is-fs="isFs"
      :log="() => openMenu('history')"
    />
    <HistoryPanel
      v-if="backlog"
      :lines="backlog"
      :current="state.line ? backlog[0] : undefined"
      :points="state.points"
      :settings="settings"
      :close="closeMenu"
      @rewind="(line) => dispatch({ type: 'rewind', index: session.log.indexOf(line) })"
    />
    <span v-if="interlude instanceof CalendarLayer" class="sr-only" role="status">{{ interlude.stamp }}</span>
    <Calendar
      v-if="state.calendar"
      :card="state.calendar"
      :compact="!!state.line || !!state.choices.length"
      :reduced="reduced"
    />
    <div class="sr-only" aria-live="polite">{{ state.liveText }}</div>
    <div v-if="state.endCard" class="endcard" role="status" @pointerdown="onExit()" title="点击返回标题">
      <b>～ {{ state.endCard }} ～</b>
    </div>
  </div>
</template>

<style scoped>
.replay-exit {
  position: absolute;
  z-index: 12;
  top: max(10px, var(--safe-t));
  right: max(10px, var(--safe-r));
  background: #081932cc;
  color: var(--ink);
  border: 1px solid var(--line);
  backdrop-filter: blur(14px);
}
</style>
