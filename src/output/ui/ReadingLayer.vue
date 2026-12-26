<script setup lang="ts">
import { computed, shallowRef, watch, onMounted, onUnmounted } from "vue";
import { readingStyle, type Typography } from "./readingStyle";
import type { Choice as ReaderChoice } from "../../core/runner";
import type { ReaderLine, ReaderRow } from "../../core/session";
import type { GameAction } from "../../core/actions";

import { extraChapter } from "../../core/extras";
import { moveChoice, bindReadingGestures } from "../../input/gestures";
import { pageStep } from "./pagination";
import "./novel.css";
import WindowPlate from "./WindowPlate.vue";
import "./reading-touch.css";
import "./classic-window.css";

interface ReadingProps {
  held?: { novel: boolean; frames?: number; height: number };
  animated?: boolean;
  line: ReaderLine | null;
  choices: ReaderChoice[];
  rows: ReaderRow[];
  selected: number;
  dispatch: (action: GameAction) => void;
  interruptible: boolean;
  canReplay: boolean;
  onReadOffset?: (line: ReaderLine, offset: number) => void;
  hidden: boolean;
  blocked: boolean;
  typography: Typography;
}

// Both halves stay in layout so the final line breaks are stable.
function revealText(host: HTMLElement, text: string) {
  const visible = document.createTextNode("");
  const tail = document.createElement("span");
  tail.className = "pending-text";
  host.append(visible, tail);
  let previous = -1;
  return (length: number) => {
    if (length === previous) return;
    previous = length;
    visible.data = text.slice(0, length);
    tail.textContent = text.slice(length);
  };
}

// Keep final line breaks during the reveal. DOM ownership is limited to a
// single empty div, with text nodes only, even for imported scripts.
function prepareText(host: HTMLDivElement, line: ReaderLine) {
  const { text, runs = [] } = line;
  const fragment = document.createDocumentFragment();
  const intervals = [0, line.start, text.length, ...runs.flatMap((run) => [run.start, run.end])]
    .filter((n) => Number.isInteger(n) && n >= 0 && n <= text.length)
    .sort((a, b) => a - b);
  const updates: ((length: number) => void)[] = [];
  let offset = 0;
  for (const boundary of intervals) {
    if (boundary <= offset) continue;
    const start = offset;
    const ruby = runs.find((run) => run.start === start && run.ruby && run.end <= text.length);
    const end = ruby?.end ?? boundary;
    const size = ruby?.size ?? runs.find((run) => run.size && run.start <= start && run.end >= end)?.size;
    const span = document.createElement("span");
    if (line.novel) span.dataset.start = String(start);
    if (start === line.start) span.classList.add("current-fragment");
    if (size) span.style.fontSize = Math.min(2, Math.max(0.85, size / 20)) + "em";
    const content = text.slice(start, end);
    if (ruby?.ruby && content.endsWith("（" + ruby.ruby + "）")) {
      const node = document.createElement("ruby");
      const rt = document.createElement("rt");
      const reading = ruby.ruby;
      const base = content.slice(0, -reading.length - 2);
      const showBase = revealText(node, base);
      const showReading = revealText(rt, reading);
      node.append(rt);
      span.append(node);
      updates.push((n) => {
        const length = Math.min(base.length, Math.max(0, n - start));
        showBase(length);
        showReading(Math.round((length * reading.length) / base.length));
      });
    } else {
      const show = revealText(span, content);
      updates.push((n) => show(Math.min(content.length, Math.max(0, n - start))));
    }
    fragment.append(span);
    offset = end;
  }
  host.replaceChildren(fragment);
  return (length: number) => updates.forEach((update) => update(length));
}

// The pixel offset is meaningless once a paragraph wraps to a different
// width. Remember the first fully visible glyph after paging or dragging.
function visibleGlyph(el: HTMLElement) {
  const view = el.getBoundingClientRect();
  const range = document.createRange();
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.nodeValue || node.parentElement?.closest(".pending-text,rt")) continue;
    range.selectNodeContents(node);
    const row = Array.from(range.getClientRects()).find(
      (r) => r.width > 0 && r.top >= view.top - 1 && r.bottom <= view.bottom + 1,
    );
    if (!row) continue;
    let lo = 0,
      hi = node.nodeValue.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      range.setStart(node, mid);
      range.setEnd(node, mid + 1);
      if (range.getBoundingClientRect().top < row.top - 0.5) lo = mid + 1;
      else hi = mid;
    }
    return { node, offset: lo, inset: row.top - view.top };
  }
}

// Offsets address the original line, including earlier paragraphs and ruby
// notation. DOM textContent alone omits the parentheses around ruby readings.
function savedGlyph(host: HTMLElement, index: number) {
  for (let span = host.lastElementChild; span; span = span.previousElementSibling) {
    const start = Number((span as HTMLElement).dataset.start);
    if (start > index) continue;
    const node = span.querySelector("ruby")?.firstChild ?? span.firstChild;
    if (!node?.nodeValue) return;
    return { node, offset: Math.min(index - start, node.nodeValue.length - 1), inset: 0 };
  }
}

const props = withDefaults(defineProps<ReadingProps>(), { animated: true });
const surface = shallowRef<HTMLDivElement | null>(null);
const group = shallowRef<HTMLDivElement | null>(null);
const panel = shallowRef<HTMLElement | null>(null);
const plate = shallowRef<InstanceType<typeof WindowPlate>>();
const body = shallowRef<HTMLDivElement | null>(null);
const textHost = shallowRef<HTMLDivElement | null>(null);
let renderText: (length: number) => void = () => {};
let progress = -1;
let bookmark: (flush?: boolean) => number | undefined = () => undefined;
const chapter = computed(() => (props.line?.novel ? extraChapter(props.line.scene) : null));
const options = computed(() =>
  props.rows.map((row) => ({ ...row, index: props.choices.indexOf(row.choice) })),
);
let unbind: (() => void) | undefined;
onMounted(() => {
  unbind = bindReadingGestures(surface.value!, () => body.value, props);
});
onUnmounted(() => unbind?.());
function replay(e: MouseEvent) {
  (e.currentTarget as HTMLButtonElement).blur();
  props.dispatch({ type: "replayVoice" });
}
// A prompt can open with two disabled rows before its only valid answer.
// Keep the current answer in view on entry and reflow, without stealing
// focus or moving a list the player has deliberately scrolled.
watch(
  [group, () => props.rows, () => props.choices],
  (_, __, cleanup) => {
    const list = group.value;
    if (!list) return;
    const edges = () => {
      list.toggleAttribute("data-above", list.scrollTop > 1);
      list.toggleAttribute("data-below", list.scrollHeight - list.clientHeight - list.scrollTop > 1);
    };
    const position = () => {
      const row = list.querySelector<HTMLButtonElement>('button[data-highlighted="true"]');
      if (row) {
        const first = row.offsetTop - 5;
        const last = row.offsetTop + row.offsetHeight + 5 - list.clientHeight;
        if (first < list.scrollTop || last > list.scrollTop)
          list.scrollTop = Math.min(first, Math.max(last, list.scrollTop));
      }
      edges();
    };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(list);
    for (const row of list.children) observer.observe(row);
    list.addEventListener("scroll", edges);
    cleanup(() => {
      list.removeEventListener("scroll", edges);
      observer.disconnect();
    });
  },
  { flush: "post" },
);

function hasMore() {
  const el = body.value;
  return !!el && el.scrollHeight - el.clientHeight - el.scrollTop > 1;
}

function updateCue() {
  panel.value?.classList.toggle("has-more", hasMore());
  const el = body.value;
  panel.value?.classList.toggle("scrollable", !!el && el.scrollHeight > el.clientHeight);
}

function reveal(length: number) {
  const { line } = props;
  if (!line || length === progress) return;
  progress = length;
  renderText(length);
  panel.value?.classList.toggle("revealed", length >= line.textLen);
}

watch(
  [() => props.line, textHost],
  ([line], _, cleanup) => {
    progress = -1;
    if (!line) return panel.value?.classList.remove("revealed");
    if (!body.value || !panel.value || !textHost.value) return;
    renderText = prepareText(textHost.value, line);
    body.value.scrollTop = 0;
    const resume = line.novel ? line.readOffset : undefined;
    reveal(resume === undefined ? line.start : line.textLen);
    // Keep the beginning of the new passage in view even on a short screen.
    // Do not scroll to the end of a paragraph which may span several screens.
    const anchor = textHost.value.querySelector(".current-fragment");
    const el = body.value;
    let width = 0,
      height = 0,
      contentHeight = 0,
      top = 0;
    // Font and line-spacing changes can reflow the entire novel without
    // changing the dimensions of its viewport.
    const resized = () =>
      el.clientWidth !== width || el.clientHeight !== height || el.scrollHeight !== contentHeight;
    let offset = resume,
      published = resume;
    let glyph: ReturnType<typeof visibleGlyph> =
      resume !== undefined && resume < line.textLen ? savedGlyph(textHost.value, resume) : undefined;
    let timer: number | undefined;
    const publish = () => {
      window.clearTimeout(timer);
      if (offset === undefined || published === offset) return;
      published = offset;
      props.onReadOffset?.(line, offset);
    };
    const remember = () => {
      // A browser can clamp scrollTop before notifying ResizeObserver.
      // Neither that clamp nor our own restoration is reader input.
      if (top === el.scrollTop || resized()) return;
      top = el.scrollTop;
      glyph = visibleGlyph(el);
      if (!line.novel || progress < line.textLen) return;
      // At the bottom preserve the final character and the next action
      // (advance to the next passage) even on a narrower device.
      if (!hasMore()) offset = line.textLen;
      else {
        const start = glyph?.node.parentElement?.closest<HTMLElement>("[data-start]")?.dataset.start;
        if (!glyph || start === undefined) return;
        offset = Number(start) + glyph.offset;
      }
      window.clearTimeout(timer);
      timer = window.setTimeout(publish, 150);
    };
    const layout = () => {
      const viewport = el.getBoundingClientRect();
      const changed = resized();
      if (changed && offset === line.textLen) {
        el.scrollTop = el.scrollHeight;
      } else if (changed && glyph) {
        const range = document.createRange();
        range.setStart(glyph.node, glyph.offset);
        range.setEnd(glyph.node, glyph.offset + 1);
        const rect = range.getBoundingClientRect();
        if (!width) glyph.inset = (parseFloat(getComputedStyle(el).lineHeight) - rect.height) / 2;
        const inset = Math.max(0, Math.min(glyph.inset, viewport.height - rect.height));
        el.scrollTop += rect.top - viewport.top - inset;
      } else if (anchor && line.novel && line.start > 0 && changed) {
        const first = anchor.getClientRects()[0];
        if (first)
          el.scrollTop = Math.max(0, el.scrollTop + first.top - viewport.top - viewport.height * 0.15);
      }
      width = el.clientWidth;
      height = el.clientHeight;
      contentHeight = el.scrollHeight;
      top = el.scrollTop;
      updateCue();
    };
    layout();
    bookmark = (flush = false) => {
      remember();
      if (flush) publish();
      return offset;
    };
    el.addEventListener("scroll", remember);
    el.addEventListener("scrollend", publish);
    const observer = new ResizeObserver(layout);
    observer.observe(body.value);
    if (body.value.firstElementChild) observer.observe(body.value.firstElementChild);
    cleanup(() => {
      el.removeEventListener("scroll", remember);
      el.removeEventListener("scrollend", publish);
      window.clearTimeout(timer);
      bookmark = () => undefined;
      observer.disconnect();
    });
  },
  { flush: "post" },
);

defineExpose({
  height: () => panel.value?.getBoundingClientRect().height ?? 0,
  readOffset: () => bookmark(),
  reveal,
  hasMore,
  previousPage() {
    const el = body.value;
    if (!el || el.scrollTop <= 1) return false;
    const row = parseFloat(getComputedStyle(el).lineHeight);
    el.scrollTop -= Math.max(1, Math.floor(el.clientHeight / row)) * row;
    if (props.line?.novel) bookmark(true);
    updateCue();
    return true;
  },
  page() {
    const el = body.value;
    if (!el || !hasMore()) return false;
    const before = el.scrollTop;
    const row = parseFloat(getComputedStyle(el).lineHeight);
    const view = el.getBoundingClientRect();
    const fragments: { top: number; bottom: number }[] = [];
    if (!props.line?.novel) {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      const range = document.createRange();
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (node.parentElement?.closest("rt")) continue;
        range.selectNodeContents(node);
        for (const r of range.getClientRects())
          if (r.width) fragments.push({ top: r.top - view.top, bottom: r.bottom - view.top });
      }
    }
    el.scrollTop += pageStep(el.clientHeight, row, fragments);
    if (props.line?.novel) bookmark(true);
    updateCue();
    return el.scrollTop > before;
  },
  fading: () => !!group.value?.getAnimations().length,
  tickWindow: (ms: number) => plate.value?.tick(ms),
  focusChoice(index: number) {
    group.value?.querySelectorAll<HTMLButtonElement>("button:enabled")[index]?.focus();
  },
  rects() {
    // Preserve the virtual 1280x720 coordinate contract for game probes.
    const s = Math.min(innerWidth / 1280, innerHeight / 720);
    return Array.from(group.value?.querySelectorAll<HTMLButtonElement>("button:enabled") ?? [], (b) => {
      const r = b.getBoundingClientRect();
      return [
        (r.left - innerWidth / 2) / s + 640,
        (r.top - innerHeight / 2) / s + 360,
        r.width / s,
        r.height / s,
      ];
    });
  },
});
</script>

<template>
  <div
    ref="surface"
    class="reading-layer"
    :class="{
      'hidden-dialogue': hidden,
      'novel-page': line?.novel ?? held?.novel,
    }"
    :style="readingStyle(typography)"
  >
    <div class="reading-gesture" />
    <article
      v-if="line || held"
      class="dialogue"
      :class="{ 'window-only': !line }"
      ref="panel"
      :aria-hidden="!line || hidden || blocked || undefined"
    >
      <WindowPlate
        ref="plate"
        :novel="!!(line?.novel ?? held?.novel)"
        :frames="held?.frames"
        :animated="animated"
        :paused="blocked"
      />
      <template v-if="line">
        <header v-if="chapter" class="novel-heading">
          <span>{{ chapter.series }}</span
          ><small v-if="line.paragraphs > 1">{{ line.paragraph + 1 }} / {{ line.paragraphs }}</small>
        </header>
        <div class="dialogue-speaker" :title="line.speaker || undefined" aria-hidden="true">
          {{ line.speaker }}
        </div>
        <button
          v-if="canReplay && line.speaker"
          type="button"
          class="dialogue-replay"
          title="重听本句"
          aria-label="重听本句"
          :tabindex="hidden || blocked ? -1 : 0"
          @click.stop="replay"
        >
          <svg
            width="24"
            height="20"
            viewBox="0 0 24 20"
            stroke="currentColor"
            stroke-linecap="round"
            stroke-width="1.8"
            aria-hidden="true"
          >
            <path d="M2 8v4m5-8v12m5-14v16m5-13v10m5-7v4" />
          </svg>
        </button>
        <div class="dialogue-body" ref="body" @scroll="updateCue" aria-hidden="true">
          <div ref="textHost" />
        </div>
        <span class="dialogue-cue" />
      </template>
    </article>
    <div
      v-if="choices.length"
      class="story-choices"
      ref="group"
      role="group"
      aria-label="剧情分支"
      :aria-hidden="blocked || undefined"
    >
      <button
        v-for="{ choice, index, prefix, seen } in options"
        :key="choice.value"
        type="button"
        :tabindex="blocked ? -1 : 0"
        :disabled="index < 0"
        :aria-label="prefix + choice.text + (index < 0 ? ' 未解锁' : seen ? ' 已选过' : '')"
        :data-seen="seen || undefined"
        :data-highlighted="selected === index"
        @pointermove="moveChoice($event, index, dispatch)"
        @focus="dispatch({ type: 'highlight', index })"
        @click.stop="dispatch({ type: 'choose', value: choice.value })"
      >
        <span :data-prefix="prefix">{{ choice.text }}</span
        ><small v-if="index < 0 || seen">{{ index < 0 ? "🔒 未解锁" : "已选过" }}</small>
      </button>
    </div>
  </div>
</template>
