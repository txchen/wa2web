<script setup lang="ts">
import { ref, computed, shallowRef, onMounted, onUnmounted, watch } from "vue";
import { trapTab } from "../../input/focus";
import type { Decision } from "../io/journey";
const column = 250,
  row = 174;
type Point = { node: Decision; x: number; y: number; parent?: Point; via?: string; children: Point[] };

// Construct only edges witnessed by both the saved trail and an actual pick.
// A missing predecessor stays independent; imported cycles cannot recurse.
function layout(nodes: Decision[]) {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const children = new Map<Decision, Decision[]>();
  const roots: Decision[] = [];
  for (const node of byId.values()) {
    const edge = node.save.route?.trail;
    const parent = edge && byId.get(edge.id);
    if (!edge || !parent || !parent.picked.some((p) => p.value === edge.value)) roots.push(node);
    else {
      const group = children.get(parent) ?? [];
      group.push(node);
      children.set(parent, group);
    }
  }
  const points = new Map<Decision, Point>();
  const wrap = Math.ceil(Math.sqrt(nodes.length));
  let left = 0,
    top = 0,
    width = 0,
    height = 0;
  for (const root of [...roots, ...byId.values()]) {
    if (points.has(root)) continue;
    const stack: { node: Decision; parent?: Point }[] = [{ node: root }];
    const tree: Point[] = [];
    let leaves = 0,
      depth = 0;
    while (stack.length) {
      const { node, parent } = stack.pop()!;
      if (points.has(node)) continue;
      const via = parent?.node.picked.find((p) => p.value === node.save.route?.trail?.value)?.text;
      const point: Point = { node, x: 0, y: parent ? parent.y + 1 : 0, parent, via, children: [] };
      depth = Math.max(depth, point.y + 1);
      parent?.children.push(point);
      points.set(node, point);
      tree.push(point);
      const next = children.get(node) ?? [];
      for (let i = next.length - 1; i >= 0; i--) stack.push({ node: next[i], parent: point });
    }
    for (const p of tree) if (!p.children.length) p.x = leaves++;
    if (left && left + leaves > wrap) {
      left = 0;
      top = height;
    }
    // Derive parent positions from their outermost children, bottom-up.
    for (let i = tree.length - 1; i >= 0; i--) {
      const p = tree[i],
        kids = p.children;
      p.x = kids.length ? (kids[0].x + kids[kids.length - 1].x) / 2 : (left + p.x + 0.5) * column;
      p.y = (top + p.y + 0.5) * row;
    }
    left += leaves;
    width = Math.max(width, left);
    height = Math.max(height, top + depth);
  }
  return { points, width: width * column, height: height * row };
}

const { nodes, selected, finish } = defineProps<{
  nodes: Decision[];
  selected: Decision;
  label: (node: Decision) => string;
  caption: (node: Decision) => string;
  finish: (node?: Decision) => void;
}>();
const modal = shallowRef<HTMLDialogElement>();
const view = shallowRef<HTMLDivElement>();
const cards = new Map<Decision, HTMLButtonElement>();
let drag: { x: number; y: number; left: number; top: number; moved: boolean } | undefined;
const { points, width, height } = layout(nodes);
const focus = shallowRef(selected);
const zoom = ref<number | null>(1);
const fit = ref(1);
const scale = computed(() => zoom.value ?? fit.value);
const overview = computed(() => scale.value < 0.5);
const path = computed(() => {
  const trail = new Set<Decision>();
  for (let p = points.get(focus.value); p; p = p.parent) trail.add(p.node);
  return trail;
});
const edges = computed(() =>
  [...points.values()]
    .filter((p) => p.parent)
    .sort((a, b) => Number(path.value.has(a.node)) - Number(path.value.has(b.node)))
    .map(({ node, parent, x, y }) => ({
      node,
      d: ["M", parent!.x, parent!.y, "V", (y + parent!.y) / 2, "H", x, "V", y].join(" "),
    })),
);
const center = (node: Decision) => cards.get(node)?.scrollIntoView({ block: "center", inline: "center" });
function adjust(factor: number) {
  zoom.value = Math.max(0.5, Math.min(2, scale.value * factor));
}
function locate() {
  zoom.value = 1;
  cards.get(selected)?.focus();
  center(selected);
}
onMounted(() => {
  const dialog = modal.value!,
    pane = view.value!;
  dialog.showModal();
  function resize() {
    fit.value = Math.min(1.5, pane.clientWidth / width, pane.clientHeight / height);
  }
  resize();
  const observer = new ResizeObserver(resize);
  observer.observe(pane);
  cards.get(selected)?.focus({ preventScroll: true });
  center(selected);
  onUnmounted(() => {
    observer.disconnect();
    dialog.close();
  });
});
watch(scale, () => center(focus.value), { flush: "post" });
// A controller's cancel key is dispatched on window. Consume it before
// the title screen or game menu also closes the underlying save library.
const key = (e: KeyboardEvent) => {
  if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing || e.defaultPrevented) return;
  const point = points.get(focus.value);
  if (e.key === "Escape") finish();
  else if (e.key === "+" || e.key === "=") adjust(1.25);
  else if (e.key === "-") adjust(0.8);
  else if (e.key === "0") zoom.value = null;
  else if (e.key === "1") zoom.value = 1;
  else {
    const node =
      e.key === "Home"
        ? nodes[0]
        : e.key === "End"
          ? nodes[nodes.length - 1]
          : e.key === "PageUp"
            ? point?.parent?.node
            : e.key === "PageDown"
              ? point?.children[0]?.node
              : undefined;
    if (!node) return;
    cards.get(node)?.focus();
  }
  e.preventDefault();
  e.stopImmediatePropagation();
};
window.addEventListener("keydown", key, true);

onUnmounted(() => window.removeEventListener("keydown", key, true));
function start(e: PointerEvent) {
  drag =
    e.pointerType === "mouse" && e.button === 0
      ? { x: e.clientX, y: e.clientY, left: view.value!.scrollLeft, top: view.value!.scrollTop, moved: false }
      : undefined;
}
function move(e: PointerEvent) {
  const d = drag;
  if (!d || !(e.buttons & 1)) return;
  const dx = d.x - e.clientX,
    dy = d.y - e.clientY;
  if (!d.moved && Math.hypot(dx, dy) < 6) return;
  d.moved = true;
  view.value!.setPointerCapture(e.pointerId);
  view.value!.scrollTo(d.left + dx, d.top + dy);
}
function click(e: MouseEvent) {
  if (!e.detail) return;
  if (drag?.moved) {
    e.stopPropagation();
    e.preventDefault();
    return;
  }
  // A very long route can fit only as a thin overview. Let the whole
  // viewport target the nearest point, not a sub-pixel button.
  if (overview.value) {
    e.preventDefault();
    e.stopPropagation();
    const rect = view.value!.firstElementChild!.getBoundingClientRect();
    let nearest = focus.value,
      best = Infinity;
    for (const { x, y, node } of points.values()) {
      const distance = Math.hypot(
        e.clientX - rect.left - x * scale.value,
        e.clientY - rect.top - y * scale.value,
      );
      if (distance < best) {
        best = distance;
        nearest = node;
      }
    }
    zoom.value = 1;
    cards.get(nearest)?.focus({ preventScroll: true });
  }
}
</script>

<template>
  <Teleport to="body">
    <dialog
      class="overlay journey-chart"
      aria-label="已到达的路线全图"
      ref="modal"
      @cancel.prevent="finish()"
    >
      <div class="chart-window" @keydown.stop="trapTab">
        <header>
          <button @click="finish()">返回</button><strong>路线全图</strong>
          <button aria-label="缩小" :disabled="scale <= 0.5" @click="adjust(0.8)">−</button>
          <button aria-label="还原缩放" @click="zoom = 1">
            {{ scale < 0.01 ? "<1" : Math.round(100 * scale) }}%
          </button>
          <button aria-label="放大" :disabled="scale >= 2" @click="adjust(1.25)">＋</button>
          <button :aria-pressed="zoom === null" @click="zoom = null">适应</button>
          <button @click="locate">定位</button>
        </header>
        <div
          class="chart-viewport"
          ref="view"
          :data-overview="overview || undefined"
          :title="overview ? '轻触任意位置以放大附近分支' : undefined"
          @pointerdown="start"
          @pointermove="move"
          @click.capture="click"
        >
          <div class="chart-board" :style="{ width: width * scale + 'px', height: height * scale + 'px' }">
            <svg :viewBox="'0 0 ' + width + ' ' + height" aria-hidden="true">
              <path
                v-for="{ node, d } in edges"
                :key="node.id"
                :class="path.has(node) ? 'on-path' : undefined"
                :d="d"
              />
            </svg>
            <button
              v-for="{ node, x, y, via } in points.values()"
              :key="node.id"
              class="chart-node"
              :aria-current="node === selected ? 'step' : undefined"
              :data-path="path.has(node) || undefined"
              :ref="
                (el) => {
                  if (el) cards.set(node, el as HTMLButtonElement);
                  else cards.delete(node);
                }
              "
              :style="{
                left: x * scale + 'px',
                top: y * scale + 'px',
                transform: 'translate(-50%,-50%) scale(' + scale + ')',
              }"
              @focus="focus = node"
              @click="finish(node)"
            >
              <strong>{{ label(node) }}</strong
              ><span>{{ via ?? (node.save.route?.trail ? "前序未记录" : "起点") }}</span
              ><small>{{ caption(node) }}</small>
            </button>
          </div>
        </div>
        <footer>
          <span>{{ overview ? "轻触放大　" : "" }}{{ label(focus) }}　{{ caption(focus) }}</span
          ><small>方向键移动 · 回车查看详情 · 0 适应全图</small
          ><button @click="finish(focus)">查看详情</button>
        </footer>
      </div>
    </dialog>
  </Teleport>
</template>
