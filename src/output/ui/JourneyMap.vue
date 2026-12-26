<script setup lang="ts">
import { computed, shallowRef, ref, nextTick } from "vue";
import JourneyChart from "./JourneyChart.vue";
import { activeJourney, journey, pathTo, type Decision } from "../io/journey";
import { completion, chapterOf } from "../../core/endings";
import { gameFlags, type SaveBlob } from "../io/store";
import "./journey.css";

function chapter(node: Decision) {
  return chapterOf(node.save.scene);
}

function caption(node: Decision) {
  const lines = node.save.history ?? [];
  const previous = lines[lines.length - 1];
  return previous?.text.slice(0, 48) ?? "分支选择";
}

const props = defineProps<{ load: (blob: SaveBlob) => void; current?: SaveBlob | null }>();
const { nodes, temporary } = journey();
const collection = completion(gameFlags(), nodes);
const active = computed(() => activeJourney(nodes, props.current));
const filter = ref("全部");
const selected = shallowRef(active.value.focus ?? nodes[nodes.length - 1]);
const expanded = ref(false);
const trigger = shallowRef<HTMLButtonElement>();
const detail = shallowRef<HTMLDivElement>();
const names = new Map<Decision, string>();
const counts = new Map<string, number>();
for (const node of [...nodes].sort((a, b) => a.save.idx - b.save.idx || a.id.localeCompare(b.id))) {
  const scene = node.save.scene;
  const number = (counts.get(scene) ?? 0) + 1;
  counts.set(scene, number);
  names.set(node, chapter(node) + (node.save.route?.preview ? " 预览" : "") + " · " + scene + " / " + number);
}

const label = (node: Decision) => names.get(node)!;
const path = computed(() => (selected.value ? pathTo(nodes, selected.value) : []));
const chapters = [...new Set(nodes.map(chapter))].sort();
const arrived = computed(() => nodes.filter((n) => filter.value === "全部" || chapter(n) === filter.value));
function show(node: Decision) {
  selected.value = node;
  if (filter.value !== "全部") filter.value = chapter(node);
}
function finish(node?: Decision) {
  if (node) show(node);
  expanded.value = false;
  nextTick(() => (node ? detail : trigger).value?.focus());
}
function select(e: Event) {
  const node = nodes.find((n) => n.id === (e.target as HTMLSelectElement).value);
  if (node) show(node);
}
const next = computed(() => nodes.filter((n) => n.save.route?.trail?.id === selected.value.id));
</script>

<template>
  <p v-if="!selected" class="dim">到达第一个分支后，这里会记录你的选择。</p>
  <section v-else class="journey" aria-label="已走路线">
    <p v-if="temporary" role="status">存储空间不足或权限受限，新的路线记录仅在本次会话中可用。</p>
    <div class="journey-overview">
      <button ref="trigger" aria-haspopup="dialog" @click="expanded = true">查看全图</button
      ><span>已到达 {{ nodes.length }} 个分支</span>
    </div>
    <JourneyChart
      v-if="expanded"
      :nodes="nodes"
      :selected="selected"
      :label="label"
      :caption="caption"
      :finish="finish"
    />
    <div class="journey-select">
      <select
        v-if="chapters.length > 1"
        data-pad-tabs
        aria-label="篇章"
        v-model="filter"
        @change="selected = arrived[arrived.length - 1]"
      >
        <option v-for="name in ['全部', ...chapters]" :key="name">{{ name }}</option>
      </select>
      <select aria-label="已到达的分支" :value="selected.id" @change="select">
        <option v-for="n in arrived.slice().reverse()" :key="n.id" :value="n.id">
          {{ label(n) }}　{{ caption(n) }}
        </option>
      </select>
    </div>
    <div class="journey-focus" tabindex="-1" ref="detail">
      <small>{{ label(selected) }}　{{ new Date(selected.save.at).toLocaleString() }}</small>
      <p>{{ caption(selected) }}</p>
      <button @click="load(selected.save)">回到此分支</button>
    </div>
    <ul class="journey-branches">
      <li v-if="!selected.picked.length">尚未选择</li>
      <li
        v-for="pick in selected.picked"
        :key="pick.value"
        :aria-current="active.picks.get(selected.id) === pick.value ? 'step' : undefined"
      >
        <span>{{ pick.text }}</span
        ><button
          v-for="child in next.filter((n) => n.save.route?.trail?.value === pick.value)"
          :key="child.id"
          @click="show(child)"
        >
          {{ label(child) }} →
        </button>
      </li>
    </ul>
    <template v-if="path.length > 1">
      <h3>抵达路径</h3>
      <ol class="journey-path">
        <li v-for="(node, i) in path.slice(0, -1)" :key="node.id">
          <button @click="show(node)">
            <small>{{ label(node) }}</small
            >{{ node.picked.find((o) => o.value === path[i + 1].save.route?.trail?.value)?.text }}
          </button>
        </li>
        <li aria-current="step">{{ label(selected) }}</li>
      </ol>
    </template>
  </section>
  <section class="ending-list" aria-label="结局收集">
    <h3>结局收集 <span>· {{ collection.count }} / {{ collection.items.length }}</span></h3>
    <p v-if="current?.route?.preview" class="dim">终章预览 · 本次通关不计入收集</p>
    <div data-grid>
      <div v-for="item in collection.items" :key="item.title" :class="{ reached: item.reached }">
        <small>{{ item.chapter }}</small>
        <span>{{ item.title }}</span>
        <button
          v-if="item.decision"
          :aria-label="'回到分支 · ' + item.title"
          @click="load(item.decision.save)"
        >
          分支 ↗
        </button>
      </div>
    </div>
  </section>
</template>
