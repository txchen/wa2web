<script setup lang="ts">
import { ref, computed, shallowRef, watch, onUnmounted, nextTick } from "vue";
import GalleryPhoto from "./GalleryPhoto.vue";
import StoryMovie from "./StoryMovie.vue";
import { extraSeries } from "../../core/extras";
import { audio } from "../audio/audio";
import { replayGroups, gallery, type Chapter } from "../io/gallery";
import { assetScope, movieUrl, type Manifest } from "../io/manifest";
import { readAuto } from "../io/store";
import { trapTab } from "../../input/focus";
import "./gallery.css";

const categories = [
  ["cg", "CG"],
  ["scenes", "背景鉴赏"],
  ["music", "音乐"],
  ["movies", "影片"],
  ["extras", "追加"],
  ["replay", "场景回放"],
] as const;
type Category = (typeof categories)[number][0];

// Scene previews are full-sized. Native lazy loading can fetch many screens
// at once, especially while search results are being reordered.
function watchGrid(grid: HTMLDivElement, selected: number | null) {
  const list = grid.parentElement!,
    album = list.parentElement!;
  const viewport = () => (getComputedStyle(list).overflowY === "visible" ? album : list);
  let pane = viewport(),
    width = pane.clientWidth,
    height = pane.clientHeight;
  const item = selected === null ? null : (grid.children[selected] as HTMLButtonElement);
  if (item) {
    item.focus({ preventScroll: true });
    const rect = item.getBoundingClientRect(),
      box = pane.getBoundingClientRect();
    if (rect.top < box.top || rect.bottom > box.bottom) item.scrollIntoView({ block: "center" });
  } else pane.scrollTop = 0;

  let anchor: Element | null = null;
  const resized = () => pane !== viewport() || width !== pane.clientWidth || height !== pane.clientHeight;
  const remember = () => {
    if (resized()) return;
    const box = pane.getBoundingClientRect(),
      focus = document.activeElement;
    const rect = focus?.getBoundingClientRect();
    if (focus && grid.contains(focus) && rect && rect.top < box.bottom && rect.bottom > box.top) {
      anchor = focus;
      return;
    }
    anchor = null;
    if (!pane.scrollTop) return;
    // Probe the first column, stepping beyond a gap if two rows straddle
    // the centre. Avoid reading layout for hundreds of offscreen buttons.
    const x = grid.getBoundingClientRect().left + 16,
      y = box.top + box.height / 2;
    for (const dy of [0, 16, -16]) {
      const hit = document.elementFromPoint(x, y + dy)?.closest("button");
      if (hit && grid.contains(hit)) {
        anchor = hit;
        break;
      }
    }
  };
  const resize = new ResizeObserver(() => {
    if (!resized()) return;
    pane = viewport();
    width = pane.clientWidth;
    height = pane.clientHeight;
    anchor?.scrollIntoView({ block: "center" });
  });
  resize.observe(list);
  resize.observe(album);
  list.addEventListener("scroll", remember);
  album.addEventListener("scroll", remember);
  grid.addEventListener("focusin", remember);
  remember();
  // The outer dialog also clips the list in compact mode. The list itself
  // expands to the full grid height when its scrollbar moves to the dialog.
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const image = entry.target as HTMLImageElement;
        image.src = image.dataset.src!;
        observer.unobserve(image);
      }
    },
    { root: album, rootMargin: "80px 0px" },
  );
  grid.querySelectorAll("img:not([src])").forEach((image) => observer.observe(image));
  return () => {
    observer.disconnect();
    resize.disconnect();
    list.removeEventListener("scroll", remember);
    album.removeEventListener("scroll", remember);
    grid.removeEventListener("focusin", remember);
  };
}

const props = defineProps<{
  manifest: Manifest;
  returnScene?: string;
  onReplay: (scene: string) => void;
  onClose: () => void;
  onExtra: (scene: string) => void;
}>();
const saved = readAuto();
const chapters = ["ic", "root"] as const;
const chapter = ref<Chapter>(saved && assetScope(props.manifest, saved.scene) === "root" ? "root" : "ic");
const category = ref<Category>(props.returnScene ? "replay" : "cg");
const query = ref("");
const zoom = ref<number | null>(null);
// Only the two public openings, not unreached story films or endings.
const movies = [
  { name: "启动影片", src: movieUrl(props.manifest, 0) },
  { name: "游戏开场", src: movieUrl(props.manifest, 10) },
].filter((movie) => movie.src);
const film = ref<string | null>(null);
let filmTrigger: HTMLElement | null = null;
function playFilm(event: MouseEvent, src: string | null) {
  filmTrigger = event.currentTarget as HTMLElement;
  film.value = src;
}
function closeFilm() {
  film.value = null;
  nextTick(() => filmTrigger?.focus());
}
watch(film, (src, _, cleanup) => {
  if (!src) return;
  audio.setBgmDuck(true);
  cleanup(() => audio.setBgmDuck(false));
});
const groups = computed(() => replayGroups(props.manifest));
const grid = shallowRef<HTMLDivElement>();
const back = shallowRef<HTMLButtonElement>();
let selected: number | null = null;
let start: [number, number] | null = null;
const shelf = computed(() => gallery(props.manifest, chapter.value));
const term = computed(() => query.value.trim().toLowerCase());
const pictures = computed(() =>
  (category.value === "cg" ? shelf.value.cg : shelf.value.scenes).filter((p) =>
    (p.name + " " + p.id).toLowerCase().includes(term.value),
  ),
);
const music = computed(() => shelf.value.music.filter((t) => t.name.includes(term.value)));
const active = computed(() => (zoom.value === null ? undefined : pictures.value[zoom.value]));
const extras = computed(() => extraSeries[chapter.value === "ic" ? 0 : 1]);
const current = computed(() => (category.value === "music" ? music.value.length : pictures.value.length));
watch(
  [grid, pictures, () => !!active.value],
  (_, __, cleanup) => {
    if (!grid.value || active.value) return;
    cleanup(watchGrid(grid.value, selected));
    selected = null;
  },
  { flush: "post" },
);
function closePhoto() {
  selected = zoom.value;
  zoom.value = null;
}
function move(step: number) {
  if (document.activeElement?.closest(".album-frame")) back.value?.focus();
  if (zoom.value !== null) zoom.value = (zoom.value + step + pictures.value.length) % pictures.value.length;
}
function key(e: KeyboardEvent) {
  if (e.repeat || e.defaultPrevented) return;
  if (film.value) {
    if (e.key !== "Escape" && (![" ", "Enter"].includes(e.key) || e.target instanceof HTMLButtonElement))
      return;
    closeFilm();
  } else if (e.key === "Escape") {
    if (active.value) closePhoto();
    else if (query.value) query.value = "";
    else props.onClose();
  } else if (active.value && ["ArrowLeft", "ArrowRight"].includes(e.key))
    move(e.key === "ArrowLeft" ? -1 : 1);
  else return;
  e.preventDefault();
  e.stopPropagation();
}
window.addEventListener("keydown", key, true);
onUnmounted(() => window.removeEventListener("keydown", key, true));
type Track = (typeof music.value)[number];
const track = shallowRef<Track>();
const toggleButton = shallowRef<HTMLButtonElement>();
const clock = shallowRef<ReturnType<typeof audio.bgmClock>>();
const paused = ref(false);
const currentTrack = computed(() => track.value ?? music.value[0]);
const number = computed(() => shelf.value.music.indexOf(currentTrack.value) + 1);
function clockText(seconds: number) {
  if (!Number.isFinite(seconds) || seconds <= 0) return "00:00";
  return (
    String(Math.floor(seconds / 60)).padStart(2, "0") +
    ":" +
    String(Math.floor(seconds % 60)).padStart(2, "0")
  );
}
function stop() {
  audio.stopBgmNow();
  track.value = undefined;
  clock.value = undefined;
  paused.value = false;
}
function play(t: Track, resume = false) {
  const offset = resume ? clock.value?.position : undefined;
  track.value = t;
  paused.value = false;
  void audio.playBgm(t.url, 0, t.tail, true, 1, offset);
  clock.value = audio.bgmClock();
}
function toggle() {
  if (!track.value || paused.value) return play(currentTrack.value, paused.value);
  clock.value = audio.bgmClock();
  audio.stopBgmNow();
  paused.value = true;
}
function change(delta: number) {
  const list = music.value;
  const i = list.indexOf(currentTrack.value);
  play(list[i < 0 ? (delta > 0 ? 0 : list.length - 1) : (i + delta + list.length) % list.length]);
}
watch([category, chapter], ([value], _, cleanup) => {
  if (value !== "music") return;
  const timer = setInterval(() => {
    if (!track.value || paused.value) return;
    clock.value = audio.bgmClock();
    if (!clock.value) track.value = undefined;
  }, 200);
  cleanup(() => {
    clearInterval(timer);
    stop();
  });
});
function edge(e: KeyboardEvent) {
  if (e.key !== "Home" && e.key !== "End") return;
  e.preventDefault();
  const tile = e.key === "Home" ? grid.value?.firstElementChild : grid.value?.lastElementChild;
  (tile as HTMLButtonElement)?.focus();
}
function touch(e: TouchEvent) {
  const p = e.touches[0];
  start = e.touches.length === 1 ? [p.clientX, p.clientY] : null;
}
function swipe(e: TouchEvent) {
  if (!start) return;
  const [x, y] = start;
  start = null;
  const p = e.changedTouches[0],
    dx = p.clientX - x;
  if (Math.abs(dx) > 55 && Math.abs(dx) > Math.abs(p.clientY - y) * 1.4) move(dx < 0 ? 1 : -1);
}
function loaded(src: string) {
  const preview = grid.value?.children[zoom.value!]?.querySelector("img");
  if (preview?.alt) preview.src = src;
}
</script>

<template>
  <div class="overlay album-overlay">
    <div
      class="album"
      role="dialog"
      aria-modal="true"
      aria-label="回想"
      @keydown="trapTab"
      :hidden="!!active || !!film"
    >
      <header>
        <h2>回想</h2>
        <div v-if="category !== 'replay'" class="album-group" role="group" aria-label="篇章">
          <button
            v-for="s in chapters"
            :key="s"
            :aria-pressed="chapter === s"
            @click="
              chapter = s;
              query = '';
            "
          >
            {{ s === "ic" ? "IC" : "CC / Coda" }}
          </button>
        </div>
        <button data-back v-focus="!returnScene || category !== 'replay'" @click="onClose">关闭</button>
      </header>
      <div class="album-bar">
        <div class="album-group" role="group" aria-label="分类" data-pad-tabs>
          <button
            v-for="[id, label] in categories"
            :key="id"
            :aria-pressed="category === id"
            @click="
              category = id;
              query = '';
            "
          >
            {{ label }}
          </button>
        </div>
        <template v-if="category !== 'movies' && category !== 'extras' && category !== 'replay'"
          ><span aria-live="polite">{{ current }} {{ category === "music" ? "首" : "幅" }}</span>
          <input type="search" aria-label="搜索回想" tabindex="0" placeholder="名称或编号" v-model="query"
        /></template>
      </div>
      <div class="album-scroll" :key="category + chapter">
        <div v-if="category === 'movies'" class="album-music">
          <button v-for="movie in movies" :key="movie.name" @click="playFilm($event, movie.src)">
            {{ movie.name }}
          </button>
        </div>
        <div v-else-if="category === 'extras'" class="album-music">
          <button v-for="item in extras.chapters" :key="item.scene" @click="onExtra(item.scene)">
            {{ item.title }}
          </button>
        </div>
        <template v-else-if="category === 'replay'">
          <div v-if="!groups.length" class="album-empty">
            <strong>尚无可回放的场景</strong>阅读剧情后，已读场景会自动收录在这里。
          </div>
          <section v-for="group in groups" :key="group.name" class="replay-group">
            <h3>{{ group.name }} <small>· {{ group.scenes.length }}</small></h3>
            <div class="album-music" data-grid>
              <button
                v-for="scene in group.scenes"
                :key="scene.id"
                v-focus="returnScene === scene.id"
                @click="onReplay(scene.id)"
              >
                <span>{{ scene.id }}</span><small>{{ scene.title ?? group.name }}</small
                ><span aria-hidden="true">▷</span>
              </button>
            </div>
          </section>
        </template>
        <div v-else-if="!current" class="album-empty">
          <svg
            viewBox="0 0 56 56"
            width="56"
            height="56"
            fill="none"
            stroke="currentColor"
            stroke-width="1.6"
            aria-hidden="true"
          >
            <rect x="12" y="23" width="32" height="25" rx="5" />
            <path d="M18 23v-6a10 10 0 0 1 20 0v6M28 33v6" />
            <circle cx="28" cy="33" r="2" />
          </svg>

          <strong>{{ term ? "没有匹配的内容" : "尚未解锁 CG" }}</strong>
          <span>{{ term ? "试试其他名称或编号" : "阅读剧情后，看过的画面会自动收录在这里。" }}</span>
          <button
            @click="
              if (!term) category = 'scenes';
              query = '';
            "
          >
            {{ term ? "清除搜索" : "浏览背景" }}
          </button>
        </div>
        <div v-else-if="category === 'music'" data-grid class="album-music">
          <button
            v-for="t in music"
            :key="t.url"
            :aria-pressed="track === t"
            @click="
              play(t);
              if (!$event.detail) toggleButton?.focus();
            "
          >
            <span>{{ t.name }}</span
            ><small>{{
              track === t ? (paused ? "已暂停" : "播放中") : t.tail ? "前奏 · 循环" : "单曲"
            }}</small>
          </button>
        </div>
        <div v-else data-grid class="album-grid" ref="grid" @keydown="edge">
          <button v-for="(p, i) in pictures" type="button" :key="p.image" @click="zoom = i">
            <img
              alt=""
              :data-src="p.preview"
              decoding="async"
              @error="($event.target as HTMLImageElement).alt = '预览加载失败'"
              @load="($event.target as HTMLImageElement).alt = ''"
            />
            <span>{{ p.name }}</span>
          </button>
        </div>
      </div>
      <footer>
        <span v-if="category === 'movies'">选择影片播放</span>
        <span v-else-if="category === 'extras'">{{ extras.title }}</span>
        <span v-else-if="category === 'replay'">仅回放已读场景 · 不写入存档或进度，结束后返回回想</span>
        <template v-else-if="category === 'music'">
          <div class="transport" v-if="currentTrack" role="group" aria-label="播放控制">
            <div>
              <strong>{{ currentTrack.name }}</strong> <small>{{ number }} / {{ shelf.music.length }}</small>
              <span v-if="!track">选择曲目试听</span>
              <span v-else class="track-time"
                >{{ track.tail ? (clock?.position.part ? "循环" : "前奏") : "单曲" }}　{{
                  clockText(clock?.position.seconds ?? 0)
                }}
                / {{ clock?.duration ? clockText(clock.duration) : "--:--" }}</span
              >
            </div>
            <div data-grid>
              <button aria-label="上一首" :disabled="!current" @click="change(-1)">◀</button>
              <button ref="toggleButton" @click="toggle">
                {{ !track ? "播放" : paused ? "继续播放" : "暂停" }}
              </button>
              <button aria-label="下一首" :disabled="!current" @click="change(1)">▶</button>
              <button data-stop :disabled="!track" @click="stop">停止播放</button>
            </div>
          </div> </template
        ><span v-else>{{ category === "cg" ? "只展示在本篇章看过的 CG" : "收录开场与已到访的背景" }}</span>
      </footer>
    </div>
    <StoryMovie
      v-if="film"
      v-focus
      tabindex="-1"
      role="dialog"
      aria-label="影片"
      :src="film"
      @finish="closeFilm"
      @pad-back="closeFilm"
      @keydown="trapTab"
    />
    <div
      v-if="active"
      role="dialog"
      aria-modal="true"
      aria-label="查看原图"
      class="album-photo"
      @keydown="trapTab"
      @touchstart.passive="touch"
      @touchend.passive="swipe"
    >
      <GalleryPhoto :key="active.image" :picture="active" @retry="back?.focus()" @loaded="loaded" />
      <nav>
        <button data-pad-prev aria-label="上一张" :disabled="pictures.length < 2" @click="move(-1)">‹</button>
        <span aria-live="polite">{{ active.name }}　{{ (zoom ?? 0) + 1 }}/{{ pictures.length }}</span>
        <button data-pad-next aria-label="下一张" :disabled="pictures.length < 2" @click="move(1)">›</button>
        <button data-back ref="back" v-focus @click="closePhoto">返回</button>
      </nav>
    </div>
  </div>
</template>
