<script setup lang="ts">
import { ref, shallowRef, watch, computed, onMounted, onUnmounted, nextTick } from "vue";
import { vModal } from "./modal";
import { audio } from "../audio/audio";
import type { HistoryLine, SaveBlob, Settings } from "../io/store";
import { trapTab } from "../../input/focus";
import { readingStyle } from "./readingStyle";
import "./history.css";

interface Props {
  lines: HistoryLine[]; // Newest first, including any previously imported text-only rows.
  points: WeakMap<HistoryLine, SaveBlob>;
  current?: HistoryLine;
  settings: Settings;
  close: () => void;
  onRewind: (line: HistoryLine, point: SaveBlob) => void;
}

const normalize = (text: string) => text.normalize("NFKC").toLowerCase();
const historyTarget = (target: EventTarget | null) =>
  target instanceof Element ? target.closest("button,.history-line p") : null;

// Remember a character rather than a row number. A paragraph may be
// several screens high and a rotation can change every line break.
function bookmark(list: HTMLDivElement, pane: HTMLElement) {
  const top = pane.scrollTop;
  if (top <= 0)
    return (view: HTMLElement) => {
      view.scrollTop = 0;
    };
  if (pane.scrollHeight - top - pane.clientHeight <= 1)
    return (view: HTMLElement) => {
      view.scrollTop = view.scrollHeight;
    };
  const box = pane.getBoundingClientRect(),
    active = document.activeElement;
  const rect = active?.getBoundingClientRect();
  let anchor: Element | Range | null = null;
  if (active && list.contains(active) && rect && rect.top >= box.top && rect.bottom <= box.bottom) {
    anchor = active;
  } else {
    const x = box.left + box.width / 2,
      y = box.top + box.height / 2;
    const caret = document.caretPositionFromPoint?.(x, y);
    const range = caret ? document.createRange() : document.caretRangeFromPoint?.(x, y);
    if (range && caret) range.setStart(caret.offsetNode, caret.offset);
    if (range && list.contains(range.startContainer) && range.getBoundingClientRect().height) anchor = range;
    else anchor = document.elementFromPoint(x, y)?.closest(".history-line") ?? null;
  }
  if (!anchor)
    return (view: HTMLElement) => {
      view.scrollTop = top;
    };
  const mid = () => {
    const r = anchor.getBoundingClientRect();
    return r.top + r.height / 2;
  };
  const fraction = (mid() - box.top) / box.height;
  return (view: HTMLElement) => {
    const bounds = view.getBoundingClientRect();
    view.scrollTop += mid() - bounds.top - fraction * bounds.height;
  };
}

// In compact layouts the filters and list share a scroll container. A
// rotation can change both the scrolling element and every line break.
function preservePosition(list: HTMLDivElement) {
  const body = list.parentElement!;
  const viewport = () => (getComputedStyle(list).overflowY === "visible" ? body : list);
  let pane = viewport(),
    width = pane.clientWidth,
    height = pane.clientHeight,
    top = NaN;
  let restore: ReturnType<typeof bookmark>;
  let usingTools = false;
  const focus = () => {
    usingTools = !!body.querySelector(".history-tools:focus-within");
  };
  const resized = () => pane !== viewport() || width !== pane.clientWidth || height !== pane.clientHeight;
  const remember = () => {
    if (pane.scrollTop === top || resized()) return;
    top = pane.scrollTop;
    restore = bookmark(list, pane);
    if (usingTools && pane === body) {
      const box = pane.getBoundingClientRect(),
        rect = document.activeElement?.getBoundingClientRect();
      if (!rect || rect.top < box.top || rect.bottom > box.bottom) usingTools = false;
    }
  };
  const observer = new ResizeObserver(() => {
    if (!resized()) return;
    pane = viewport();
    width = pane.clientWidth;
    height = pane.clientHeight;
    restore(pane);
    const active = document.activeElement;
    if (usingTools && active?.closest(".history-tools") && body.contains(active))
      active.scrollIntoView({ block: "nearest" });
    top = pane.scrollTop;
  });
  observer.observe(list);
  observer.observe(body);
  list.addEventListener("scroll", remember);
  body.addEventListener("scroll", remember);
  body.addEventListener("focusin", focus);
  remember();
  focus();
  return () => {
    observer.disconnect();
    list.removeEventListener("scroll", remember);
    body.removeEventListener("scroll", remember);
    body.removeEventListener("focusin", focus);
  };
}

const props = defineProps<Props>();
const rollback = shallowRef<{ line: HistoryLine; point: SaveBlob }>();
function back() {
  if (toolsOpen.value && search.value?.getClientRects().length && document.activeElement === search.value) {
    closeTools();
    return;
  }
  props.close();
}
const query = ref(""),
  filter = ref("all"),
  oldestFirst = ref(false);
const playing = ref<number | null>(null);
const continuous = ref(false),
  failed = ref(false),
  toolsOpen = ref(false),
  away = ref(false),
  returning = ref(false);
const search = shallowRef<HTMLInputElement>();
const list = shallowRef<HTMLDivElement>();
let returnTo: ReturnType<typeof bookmark> | null = null;
let follow = false;
let touch: { time: number; x: number; y: number; target: Element | null; cancelled: boolean } | null = null;
function cancelTouch() {
  if (touch) touch.cancelled = true;
}

// An interrupted contact can resume over a different line without a
// pointercancel (rotation, app switching, or a second finger).
const another = (e: PointerEvent) => {
  if (e.pointerType === "touch" && !e.isPrimary) cancelTouch();
};
window.addEventListener("pointerdown", another, true);
window.addEventListener("resize", cancelTouch);
window.addEventListener("blur", cancelTouch);
document.addEventListener("visibilitychange", cancelTouch);
onUnmounted(() => {
  window.removeEventListener("pointerdown", another, true);
  window.removeEventListener("resize", cancelTouch);
  window.removeEventListener("blur", cancelTouch);
  document.removeEventListener("visibilitychange", cancelTouch);
});

let session = 0;
const rows = computed(() =>
  props.lines.map((line, id) => ({
    line,
    id,
    point: props.points.get(line),
    text: normalize((line.speaker ?? "") + " " + line.text),
    replay: !!line.voice && audio.supported,
  })),
);
const speakers = computed(() =>
  Array.from(new Set(props.lines.flatMap((l) => (l.speaker ? [l.speaker] : [])))),
);
const matches = computed(() => {
  const terms = normalize(query.value).trim().split(/\s+/);
  return rows.value.filter(({ line, point, text }) => {
    if (filter.value === "voice" && !line.voice) return false;
    if (filter.value === "rewind" && !point) return false;
    if (filter.value === "choice" && point?.cursor?.kind !== "choice") return false;
    if (filter.value.startsWith("who:") && line.speaker !== filter.value.slice(4)) return false;
    return terms.every((t) => text.includes(t));
  });
});
const voiced = computed(() => matches.value.filter((r) => r.line.voice));
const ordered = computed(() => (oldestFirst.value ? [...matches.value].reverse() : matches.value));
const canRewind = computed(() => matches.value.filter((r) => r.point).length);
// Cancel before leaving the dialog or changing the set of matching lines.
// A late decoder callback must never resume the queue over the live scene.
onUnmounted(() => {
  session++;
  audio.stopReplay();
});
function stop() {
  session++;
  audio.stopReplay();
  playing.value = null;
  continuous.value = false;
  failed.value = false;
}
async function play(id?: number) {
  const stopping = id === undefined ? continuous.value : playing.value === id;
  stop();
  if (stopping) return;
  returnTo = null;
  follow = true;
  const token = session;
  const queue = id === undefined ? [...voiced.value].reverse() : [rows.value[id]];
  if (id === undefined) {
    oldestFirst.value = true;
    continuous.value = true;
  }
  for (const row of queue) {
    const url = row.line.voice;
    if (!url) continue;
    playing.value = row.id;
    const result = await audio.replayVoice(url);
    if (token !== session) return;
    if (result !== "ended") {
      failed.value = result === "failed";
      break;
    }
  }
  playing.value = null;
  continuous.value = false;
}
watch(
  [list, query, filter, oldestFirst],
  (_, __, cleanup) => {
    if (!list.value) return;
    returnTo = null;
    returning.value = false;
    list.value.scrollTop = 0;
    cleanup(preservePosition(list.value));
  },
  { flush: "post" },
);
watch(
  [playing, continuous],
  () => {
    if (playing.value !== null && follow)
      list.value?.querySelector("[data-playing]")?.scrollIntoView({ block: "nearest" });
  },
  { flush: "post" },
);

function browse() {
  follow = false;
}
// In landscape the tools share the scrolling pane with the lines. Offer
// the same header shortcut once the search field leaves the viewport.
// A short split screen already has a permanent expand/collapse button.
onMounted(() => {
  const pane = list.value?.parentElement;
  if (!pane) return;
  let folded = false;
  const sync = () => {
    away.value = pane.scrollTop > 2 && !folded;
  };
  const resize = () => {
    folded = !!getComputedStyle(pane).getPropertyValue("--history-fold");
    sync();
  };
  const observer = new ResizeObserver(resize);
  observer.observe(pane);
  pane.addEventListener("scroll", sync);
  resize();
  onUnmounted(() => {
    observer.disconnect();
    pane.removeEventListener("scroll", sync);
  });
});
function openTools() {
  browse();
  const el = list.value;
  if (el && el.parentElement) {
    returning.value = el.parentElement.scrollTop > 2;
    returnTo = bookmark(el, el.parentElement);
    el.parentElement.scrollTop = 0;
  }
  away.value = false;
  toolsOpen.value = true;
  if (search.value?.getClientRects().length) {
    search.value.focus({ preventScroll: true });
    search.value.select();
  }
}
function closeTools() {
  const el = list.value,
    body = el?.parentElement;
  // If the reader scrolled past the filters, keep the new position.
  if (el && body && el.getBoundingClientRect().top <= body.getBoundingClientRect().top)
    returnTo = bookmark(el, body);
  else if (body && !returnTo) body.scrollTop = 0;
  // Keep the focused shortcut mounted through the layout-effect scroll.
  // Otherwise keyboard input falls back to the page until the next tap.
  if (returning.value && body && !getComputedStyle(body).getPropertyValue("--history-fold"))
    away.value = true;
  returning.value = false;
  toolsOpen.value = false;
}
watch(
  toolsOpen,
  () => {
    if (toolsOpen.value || !list.value?.parentElement) return;
    returnTo?.(list.value.parentElement);
    returnTo = null;
  },
  { flush: "post" },
);

// After a phone rotates, the compact toolbar button can lose focus.
function find(e: globalThis.KeyboardEvent) {
  if (e.isComposing || e.altKey || e.defaultPrevented) return;
  if (
    !((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") &&
    !(e.target !== search.value && e.key === "/")
  )
    return;
  e.preventDefault();
  const focus = () => {
    search.value?.focus();
    search.value?.select();
    search.value?.scrollIntoView({ block: "nearest" });
  };
  if (search.value?.getClientRects().length) {
    if (list.value?.parentElement?.scrollTop) openTools();
    focus();
  } else {
    openTools();
    nextTick(focus);
  }
}
window.addEventListener("keydown", find);
onUnmounted(() => window.removeEventListener("keydown", find));

function page(direction: number) {
  browse();
  const el = list.value;
  if (!el?.parentElement) return;
  const pane = getComputedStyle(el).overflowY === "visible" ? el.parentElement : el;
  pane.scrollTop += direction * pane.clientHeight * 0.85;
}

function keyboard(e: KeyboardEvent) {
  if (e.isComposing || e.altKey) return;
  if (["Home", "End", "PageUp", "PageDown", "ArrowUp", "ArrowDown", "Tab"].includes(e.key)) browse();
  const field = e.target === search.value;
  // The close button receives initial focus outside the scrolling area.
  // Page keys should still browse the log without changing the story.
  if (!field && !(e.target instanceof HTMLSelectElement) && (e.key === "PageDown" || e.key === "PageUp")) {
    e.preventDefault();
    page(e.key === "PageDown" ? 1 : -1);
    return;
  }
  if (
    (field && (e.key === "Enter" || e.key === "ArrowDown")) ||
    (!field && !(e.target instanceof HTMLSelectElement) && ["Home", "End"].includes(e.key))
  ) {
    e.preventDefault();
    const items = list.value?.querySelectorAll<HTMLElement>(".history-line p");
    if (items?.length) items[e.key === "End" ? items.length - 1 : 0].focus();
  } else trapTab(e);
}

function down(e: PointerEvent) {
  touch =
    e.pointerType === "touch"
      ? {
          time: e.timeStamp,
          x: e.clientX,
          y: e.clientY,
          target: historyTarget(e.target),
          cancelled: !e.isPrimary,
        }
      : null;
}
function move(e: PointerEvent) {
  const start = touch;
  if (start && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 10) cancelTouch();
}
function up(e: PointerEvent) {
  // Touch capture keeps pointerup on the original row even when
  // continuous playback has already scrolled another row under it.
  if (touch && touch.target !== historyTarget(document.elementFromPoint(e.clientX, e.clientY))) cancelTouch();
}
function capture(e: MouseEvent) {
  // A long press can select text and still synthesize a click.
  // Never rewind or start replay when the finger lifts after that.
  const start = touch;
  touch = null;
  if (
    e.detail &&
    start &&
    (start.cancelled ||
      start.target !== historyTarget(e.target) ||
      e.timeStamp - start.time >= 600 ||
      Math.hypot(e.clientX - start.x, e.clientY - start.y) > 10)
  ) {
    e.preventDefault();
    e.stopPropagation();
  }
}
function replayKey(e: KeyboardEvent, id: number) {
  if (e.key === "Enter" || e.key === " ") {
    e.preventDefault();
    void play(id);
  }
}
</script>

<template>
  <div
    class="overlay backlog-overlay"
    role="dialog"
    aria-modal="true"
    aria-label="历史"
    @click="close"
    @keydown="keyboard"
    @pad-tools="openTools()"
    @pad-page="page(($event as CustomEvent<number>).detail)"
  >
    <div class="panel history-panel" @click.stop>
      <header>
        <h2>历史</h2>
        <span role="status">{{
          failed ? "语音载入失败" : matches.length + " / " + lines.length + " 条 · " + canRewind + " 条可回退"
        }}</span>
        <button
          v-if="playing !== null"
          class="history-stop"
          title="停止重听"
          aria-label="停止重听"
          :data-continuous="continuous"
          @click="stop"
        >
          ■
        </button>
        <button
          class="history-options"
          :aria-expanded="toolsOpen && !away"
          aria-controls="history-filters"
          :data-shortcut="away || returning"
          @click="toolsOpen && !away ? closeTools() : openTools()"
        >
          {{ toolsOpen && !away ? "收起" : "查找" }}
        </button>
        <button data-back v-focus @click="back">关闭</button>
      </header>
      <div class="history-body" @touchmove.passive="browse" @wheel.passive="browse">
        <div
          id="history-filters"
          class="history-tools"
          :data-open="toolsOpen"
          @focusin="
            browse();
            toolsOpen = true;
          "
        >
          <input
            type="search"
            ref="search"
            aria-label="查找台词或角色"
            placeholder="查找台词或角色"
            maxlength="96"
            v-model="query"
            @input="stop"
          />
          <select aria-label="筛选历史" v-model="filter" @change="stop">
            <option value="all">全部历史</option>
            <option value="rewind">可回退</option>
            <option value="choice">可重选</option>
            <option value="voice">有语音</option>
            <optgroup v-if="speakers.length" label="角色">
              <option v-for="name in speakers" :key="name" :value="'who:' + name">{{ name }}</option>
            </optgroup>
          </select>
          <button
            @click="
              stop();
              oldestFirst = !oldestFirst;
            "
          >
            {{ oldestFirst ? "最新在前" : "正序阅读" }}
          </button>
          <button
            :disabled="!voiced.length || !audio.supported"
            @click="play()"
            title="按剧情顺序重听筛选出的语音"
            :aria-pressed="continuous"
          >
            {{ continuous ? "停止连播" : "连续重听" }}
          </button>
        </div>
        <div
          class="backlog"
          ref="list"
          :style="readingStyle(settings)"
          @pointerdown.capture="down"
          @pointermove.capture="move"
          @pointercancel.capture="cancelTouch"
          @pointerup.capture="up"
          @contextmenu="($event as PointerEvent).pointerType === 'touch' && $event.stopPropagation()"
          @click.capture="capture"
        >
          <div v-if="!ordered.length" class="history-empty">
            <template v-if="lines.length"
              >没有匹配的台词。<button
                @click="
                  query = '';
                  filter = 'all';
                  search?.focus();
                "
              >
                清除筛选
              </button></template
            >
            <template v-else>尚无文本。</template>
          </div>
          <div
            v-for="{ line, id, point, replay } in ordered"
            :key="id"
            class="history-line"
            :aria-current="current === line || undefined"
            :data-playing="playing === id || undefined"
          >
            <p
              tabindex="0"
              :class="replay ? 'replay' : undefined"
              :role="replay ? 'button' : undefined"
              :aria-pressed="replay ? playing === id : undefined"
              :title="replay ? (playing === id ? '停止重听' : '点击重听这句') : undefined"
              @click="replay && play(id)"
              @keydown="replay && replayKey($event, id)"
            >
              <small v-if="current === line">当前</small>
              <template v-if="replay"
                ><span class="vico" aria-hidden="true">{{ playing === id ? "■" : "♪" }}</span
                ><span class="sr-only">{{ playing === id ? "停止重听" : "重听" }}</span></template
              >
              <b v-if="line.speaker">{{ line.speaker }}：</b>{{ line.text }}
            </p>
            <button v-if="point" class="rewind" @click="rollback = { line, point }">
              {{ point.cursor?.kind === "choice" ? "重选" : "回到此句" }}
            </button>
          </div>
        </div>
      </div>
    </div>
    <dialog
      v-if="rollback"
      v-modal
      class="panel sheet"
      aria-label="回退确认"
      @cancel.prevent="rollback = undefined"
    >
      <h2>{{ rollback.point.cursor?.kind === "choice" ? "重新选择？" : "回到此句？" }}</h2>
      <p>{{ rollback.line.text }}</p>
      <button autofocus @click="rollback = undefined">取消</button>
      <button
        @click="
          stop();
          onRewind(rollback.line, rollback.point);
        "
      >
        确认回退
      </button>
    </dialog>
  </div>
</template>
