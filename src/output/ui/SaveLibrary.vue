<script setup lang="ts">
import { computed, ref, shallowRef, watch, watchPostEffect, onUnmounted, nextTick } from "vue";
import type { LibraryProps } from "./saveLibraryProps";
import SaveSummary from "./SaveSummary.vue";
import SaveScenery from "./SaveScenery.vue";
import {
  DELETED_KEY,
  DELETED_LIMIT,
  MANUAL_KEYS,
  NOTE_LENGTH,
  PAGE_COUNT,
  PAGE_SIZE,
  checkpoints,
  exportSave,
  importSave,
  readAuto,
  readQuick,
  readSave,
  type SaveBlob,
} from "../io/store";
import {
  deleteSave,
  deletedSaves,
  matchesSlot,
  renameSave,
  restoreDeleted,
  storageMessage,
  type DeletedSave,
} from "../io/manualSaves";
import { loadManifest, type Manifest } from "../io/manifest";

import "./saves.css";
import JourneyMap from "./JourneyMap.vue";
import ProfileTransfer from "./ProfileTransfer.vue";

type Tab = "manual" | "auto" | "journey" | "deleted";
type Edit = { slot: number; target: SaveBlob; action: "note" | "remove" | "overwrite" };

function download(blob: SaveBlob) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([exportSave(blob)], { type: "application/json" }));
  link.download = `WA2-${blob.scene}-${blob.idx}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}

function pages() {
  const counts = Array<number>(PAGE_COUNT).fill(0);
  let recent: { slot: number; blob: SaveBlob } | undefined;
  for (let slot = 0; slot < MANUAL_KEYS.length; slot++) {
    const blob = readSave(slot);
    if (!blob) continue;
    counts[Math.floor(slot / PAGE_SIZE)]++;
    if (!recent || (Date.parse(blob.at) || 0) > (Date.parse(recent.blob.at) || 0)) recent = { slot, blob };
  }
  return { counts, recent };
}

// A portrait row can be twice the landscape height. Keep the first
// browsed slot (or the control being edited) rather than a pixel offset.
function followSlot(list: HTMLElement) {
  let width = list.clientWidth,
    height = list.clientHeight;
  let anchor: HTMLElement | undefined;
  const resized = () => width !== list.clientWidth || height !== list.clientHeight;
  const remember = () => {
    if (resized()) return;
    anchor = undefined;
    if (!list.scrollTop) return;
    const box = list.getBoundingClientRect();
    const active = document.activeElement;
    if (active instanceof HTMLElement && list.contains(active) && active.closest(".save-row")) {
      const r = active.getBoundingClientRect();
      if (r.top >= box.top && r.bottom <= box.bottom) anchor = active;
    }
    if (anchor) return;
    for (const el of list.querySelectorAll<HTMLElement>(".save-row")) {
      const r = el.getBoundingClientRect();
      if (r.top >= box.bottom) break;
      if (r.bottom > box.top + Math.min(44, r.height / 2)) {
        anchor = el;
        break;
      }
    }
  };
  const observer = new ResizeObserver(() => {
    if (!resized()) return;
    width = list.clientWidth;
    height = list.clientHeight;
    if (anchor && list.contains(anchor)) {
      const item = anchor.getBoundingClientRect(),
        box = list.getBoundingClientRect();
      if (item.top < box.top || item.bottom > box.bottom) list.scrollTop += item.top - box.top;
    }
    remember();
  });
  observer.observe(list);
  list.addEventListener("scroll", remember);
  list.addEventListener("focusin", remember);
  remember();
  return () => {
    observer.disconnect();
    list.removeEventListener("scroll", remember);
    list.removeEventListener("focusin", remember);
  };
}

const props = defineProps<LibraryProps>();
const input = shallowRef<HTMLInputElement>();
const pager = shallowRef<HTMLSelectElement>();
const list = shallowRef<HTMLElement>();
const manifest = shallowRef<Manifest>();
const preview = shallowRef<SaveBlob | null>(null);
const error = ref(""),
  notice = ref(""),
  checking = ref(false);
const tab = ref<Tab>(props.mode === "journey" ? "journey" : "manual");
const page = ref(0);
const expanded = ref<number | null>(null);
const edit = shallowRef<Edit | null>(null);
const note = ref("");
const index = shallowRef(pages());
const removed = shallowRef(deletedSaves());
const quickSlot = shallowRef(props.mode ? null : readQuick());
const recent = computed(() => index.value.recent);
function refresh() {
  index.value = pages();
  removed.value = deletedSaves();
  quickSlot.value = props.mode ? null : readQuick();
}
const canWrite = computed(() => tab.value === "manual" && !!props.save && props.mode !== "load");
const browse = computed(() => tab.value === "manual" && !canWrite.value);
const slots = computed(() => {
  const first = page.value * PAGE_SIZE;
  // refresh() rebuilds the index after local writes and cross-tab changes.
  void index.value;
  if (tab.value === "manual") return Array.from({ length: PAGE_SIZE }, (_, i) => readSave(first + i));
  if (tab.value === "auto") return [readAuto(), ...checkpoints()];
  return removed.value.map((row) => row.save);
});
const rows = computed(() =>
  slots.value.map((blob, i) => {
    const slot = page.value * PAGE_SIZE + i;
    const editing = tab.value === "manual" && edit.value?.slot === slot ? edit.value : null;
    const compact = browse.value && expanded.value !== slot;
    const title =
      tab.value === "manual"
        ? "存档 " + (slot + 1)
        : tab.value === "deleted"
          ? "原存档 " + (removed.value[i].slot + 1)
          : i === 0
            ? "自动档"
            : "备份 " + i;
    return { slot, blob, title, editing, compact };
  }),
);
watch(
  [list, tab, page, index, edit],
  (_, __, cleanup) => {
    if (list.value && tab.value !== "journey") cleanup(followSlot(list.value));
  },
  { flush: "post" },
);
function reset() {
  edit.value = null;
  notice.value = "";
  error.value = "";
}
function selectTab(next: Tab) {
  reset();
  expanded.value = null;
  tab.value = next;
}
function go(n: number) {
  reset();
  expanded.value = null;
  page.value = Math.min(PAGE_COUNT - 1, Math.max(0, n));
  if (n <= 0 || n >= PAGE_COUNT - 1) pager.value?.focus();
}
watch(
  [error, index],
  () => {
    if (error.value) list.value?.querySelector("[role=alert]")?.scrollIntoView({ block: "nearest" });
  },
  { flush: "post" },
);
void loadManifest()
  .then((m) => {
    manifest.value = m;
  })
  .catch(() => {});
function changed() {
  edit.value = null;
  expanded.value = null;
  notice.value = "其他标签页已更新存档。";
  refresh();
}
function storage(e: StorageEvent) {
  if (e.key === null || e.key.startsWith("wa2.save.") || e.key === DELETED_KEY || e.key === "wa2.checkpoints")
    changed();
}
window.addEventListener("storage", storage);
onUnmounted(() => window.removeEventListener("storage", storage));
function selected() {
  const file = input.value?.files?.[0];
  if (!file) return;
  input.value!.value = "";
  void selectFile(file);
}
async function selectFile(file: File) {
  reset();
  preview.value = null;
  checking.value = true;
  try {
    if (file.size > 1024 * 1024) throw new Error("存档文件过大");
    preview.value = await importSave(await file.text(), props.scenes);
  } catch {
    error.value = "无法导入。请确认是本游戏导出的单个存档，且剧本版本兼容。";
  } finally {
    checking.value = false;
  }
}

// The editor may still own focus when an action schedules the row update.
let focusFrame = 0;
onUnmounted(() => cancelAnimationFrame(focusFrame));
function focusSlot(slot: number, action: Edit["action"] | "load" = "load") {
  cancelAnimationFrame(focusFrame);
  focusFrame = requestAnimationFrame(() => {
    const row = list.value?.querySelector<HTMLElement>('[data-slot="' + slot + '"]');
    // A long note can be taller than the viewport. Return to its actual
    // control so the next direction key stays at this slot.
    (row?.querySelector<HTMLButtonElement>('[data-action="' + action + '"]:enabled') ?? row)?.focus();
  });
}
function run(action: () => void) {
  notice.value = "";
  error.value = "";
  try {
    action();
    edit.value = null;
  } catch (e) {
    error.value = storageMessage(e);
  }
  refresh();
}
function saveHere(slot: number, target: SaveBlob | null) {
  run(() => {
    if (!matchesSlot(slot, target)) throw new Error("存档已变更，请重新选择。");
    props.save?.(slot);
    if (target) focusSlot(slot, "overwrite");
  });
}
function begin(slot: number, target: SaveBlob, action: Edit["action"]) {
  reset();
  note.value = target.note ?? "";
  edit.value = { slot, target, action };
}
function cancel(slot: number) {
  focusSlot(slot, edit.value?.action);
  reset();
}
watchPostEffect((cleanup) => {
  const current = edit.value;
  if (!current) return;
  // Touch input may move focus to the document when the keyboard closes.
  // Escape should still cancel just this edit, leaving the save menu open.
  const escape = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || e.isComposing) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    cancel(current.slot);
  };
  window.addEventListener("keydown", escape, true);
  cleanup(() => window.removeEventListener("keydown", escape, true));
});
function undo(item: DeletedSave) {
  run(() => {
    const slot = restoreDeleted(item);
    tab.value = "manual";
    page.value = Math.floor(slot / PAGE_SIZE);
    notice.value = "已恢复到存档 " + (slot + 1) + "。";
    focusSlot(slot);
  });
}

function keyboard(e: KeyboardEvent) {
  if (e.isComposing) return;
  if (
    !edit.value &&
    tab.value === "manual" &&
    (e.key === "PageUp" || e.key === "PageDown") &&
    !(e.target instanceof HTMLInputElement) &&
    (!(e.target instanceof HTMLSelectElement) || e.target === pager.value)
  ) {
    e.preventDefault();
    go(page.value + (e.key === "PageUp" ? -1 : 1));
    pager.value?.focus();
  }
}
function rename({ slot, target }: Edit) {
  run(() => {
    renameSave(slot, target, note.value);
    notice.value = note.value.trim() ? "备注已保存。" : "备注已清除。";
    focusSlot(slot, "note");
  });
}
function remove({ slot, target }: Edit, title: string) {
  run(() => {
    deleteSave(slot, target);
    notice.value = "已删除" + title + "。";
    nextTick(() => list.value?.querySelector<HTMLButtonElement>(".save-notice button")?.focus());
  });
}
function more(e: MouseEvent, slot: number | null) {
  const row = (e.currentTarget as HTMLElement).closest(".save-row");
  expanded.value = slot;
  nextTick(() => row?.scrollIntoView({ block: "nearest" }));
}
</script>

<template>
  <section
    class="save-library"
    :data-browse="browse || undefined"
    aria-label="存档管理"
    ref="list"
    @keydown="keyboard"
  >
    <button
      v-if="browse && recent"
      class="save-recent"
      :key="recent.slot + ':' + recent.blob.at"
      @click="matchesSlot(recent.slot, recent.blob) ? load(recent.blob) : changed()"
    >
      <b>存档 {{ recent.slot + 1 }}</b>
      <span>{{ recent.blob.note || recent.blob.label || recent.blob.scene }}</span>
      <small>{{
        Number.isFinite(Date.parse(recent.blob.at))
          ? new Date(recent.blob.at).toLocaleString()
          : recent.blob.at
      }}</small
      ><strong>读</strong>
    </button>
    <section v-if="quickSlot" class="save-quick" aria-label="快速存档">
      <div class="save-quick-actions">
        <button @click="load(quickSlot)">快速读档</button
        ><button @click="download(quickSlot)">导出快速存档</button>
      </div>
      <div class="save-quick-info"><SaveSummary :blob="quickSlot" /></div>
    </section>
    <div class="save-tabs" data-pad-tabs>
      <button :aria-pressed="tab === 'manual'" @click="selectTab('manual')">手动存档</button>
      <button :aria-pressed="tab === 'auto'" @click="selectTab('auto')">自动与备份</button>
      <button class="journey-tab" :aria-pressed="tab === 'journey'" @click="selectTab('journey')">
        路线图
      </button>
      <button :disabled="checking" @click="input?.click()">{{ checking ? "校验中…" : "导入存档" }}</button>
      <input ref="input" type="file" hidden accept=".json,application/json" @change="selected" />
      <button
        v-if="removed.length || tab === 'deleted'"
        :aria-pressed="tab === 'deleted'"
        @click="selectTab('deleted')"
      >
        最近删除 ({{ removed.length }})
      </button>
    </div>
    <ProfileTransfer v-if="!save" :scenes="scenes" />
    <div v-if="preview" class="save-row save-preview">
      <div>
        <b>导入预览</b><SaveSummary :blob="preview" /><small>载入后将更新自动档，保留手动存档。</small>
      </div>
      <div class="save-actions">
        <button @click="preview = null">取消</button><button @click="load(preview)">确认载入</button>
      </div>
    </div>
    <nav v-if="tab === 'manual'" class="save-pages" aria-label="手动存档翻页">
      <button aria-label="上一页" :disabled="page === 0" @click="go(page - 1)">‹</button>
      <select ref="pager" :value="page" aria-label="存档页" @change="go(Number(pager?.value))">
        <option v-for="(n, p) in index.counts" :key="p" :value="p">
          第 {{ p + 1 }} 页 · {{ p * PAGE_SIZE + 1 }}–{{ (p + 1) * PAGE_SIZE }} · 已用 {{ n }}/{{ PAGE_SIZE }}
        </option>
      </select>
      <button aria-label="下一页" :disabled="page === PAGE_COUNT - 1" @click="go(page + 1)">›</button>
    </nav>
    <div v-if="notice" role="status" class="save-notice">
      {{ notice }}
      <button
        v-if="tab === 'manual' && removed.length && notice.startsWith('已删除')"
        @click="undo(removed[0])"
      >
        撤销删除
      </button>
    </div>
    <p v-if="error" role="alert">{{ error }}</p>
    <JourneyMap v-if="tab === 'journey'" :load="load" :current="current" />
    <template v-else>
      <div
        v-for="({ slot, blob, title, compact, editing }, i) in rows"
        :key="tab + slot"
        class="save-row"
        role="group"
        :aria-label="title"
        :data-compact="compact || undefined"
        :data-slot="tab === 'manual' ? slot : undefined"
        tabindex="-1"
      >
        <div class="save-info">
          <SaveScenery v-if="blob" :manifest="manifest" :blob="blob" /><span
            v-else
            class="save-vacant"
            aria-hidden="true"
          />
          <div>
            <b>{{ title }}</b><SaveSummary v-if="blob" :blob="blob" /><span v-else class="dim">空</span>
          </div>
        </div>
        <form v-if="editing?.action === 'note'" class="save-edit" @submit.prevent="rename(editing)">
          <input
            v-focus
            aria-label="存档备注"
            placeholder="添加备注，留空可清除"
            v-model="note"
            :maxlength="NOTE_LENGTH"
          />
          <button type="button" @click="cancel(slot)">取消</button><button type="submit">保存备注</button>
        </form>
        <div v-else-if="editing" class="save-confirm">
          <span>{{
            editing.action === "remove"
              ? "删除" + title + "？最近删除只保留 " + DELETED_LIMIT + " 个。"
              : "覆盖" + title + "？保留备注，旧进度移至备份。"
          }}</span>
          <button v-focus @click="cancel(slot)">取消</button>
          <button v-if="editing.action === 'remove'" class="save-danger" @click="remove(editing, title)">
            确认删除
          </button>
          <button v-else @click="saveHere(slot, editing.target)">确认覆盖</button>
        </div>
        <div v-else class="save-actions">
          <button
            v-if="canWrite"
            data-action="overwrite"
            @click="blob ? begin(slot, blob, 'overwrite') : saveHere(slot, null)"
          >
            存
          </button>
          <button v-if="tab === 'deleted'" @click="undo(removed[i])">恢复</button>
          <button v-else data-action="load" :disabled="!blob" @click="blob && load(blob)">读</button>
          <button
            v-if="blob && browse"
            class="save-more"
            aria-label="备注、导出、删除"
            :aria-expanded="!compact"
            @click="more($event, compact ? slot : null)"
          >
            ⋯
          </button>
          <template v-if="blob && !compact">
            <button v-if="tab === 'manual'" data-action="note" @click="begin(slot, blob, 'note')">
              备注
            </button>
            <button @click="download(blob)">导出</button>
            <button
              v-if="tab === 'manual'"
              class="save-danger"
              data-action="remove"
              @click="begin(slot, blob, 'remove')"
            >
              删除
            </button>
          </template>
        </div>
      </div>
    </template>
  </section>
</template>
