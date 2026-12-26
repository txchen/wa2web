<script setup lang="ts">
import { computed, ref, shallowRef, watch, onMounted, onUnmounted, nextTick } from "vue";
import type { LibraryProps } from "./saveLibraryProps";
import { vModal } from "./modal";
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

type Tab = "manual" | "quick" | "auto" | "journey" | "deleted";
type Edit = { slot: number; target: SaveBlob; action: "note" | "remove" | "overwrite" | "more" | "load" };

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

const props = defineProps<LibraryProps & { title: string; back: () => void }>();
const input = shallowRef<HTMLInputElement>();
const pager = shallowRef<HTMLSelectElement>();
const list = shallowRef<HTMLElement>();
const scroll = shallowRef<HTMLElement>();
const manifest = shallowRef<Manifest>();
const preview = shallowRef<SaveBlob | null>(null);
const error = ref(""),
  notice = ref(""),
  checking = ref(false);
const tab = ref<Tab>(props.mode === "journey" ? "journey" : "manual");
const page = ref(0);
const transfer = ref(false);
const edit = shallowRef<Edit | null>(null);
const note = ref("");
const index = shallowRef(pages());
const removed = shallowRef(deletedSaves());
const quickSlot = shallowRef(readQuick());
const recent = computed(() => index.value.recent);
function refresh() {
  index.value = pages();
  removed.value = deletedSaves();
  quickSlot.value = readQuick();
}
const canWrite = computed(() => tab.value === "manual" && !!props.save && props.mode !== "load");
const tabs = {
  manual: "手动存档",
  quick: "快速",
  auto: "自动与备份",
  deleted: "最近删除",
  journey: "路线图",
};
if (!canWrite.value && recent.value) page.value = Math.floor(recent.value.slot / PAGE_SIZE);
onMounted(() =>
  nextTick(() => {
    const cards = list.value?.querySelectorAll<HTMLButtonElement>(".primary:enabled");
    const first = list.value?.querySelector<HTMLButtonElement>(
      canWrite.value ? ".primary.vacant" : ".primary.latest",
    );
    (first ?? cards?.[0] ?? list.value?.querySelector<HTMLButtonElement>("[aria-pressed=true]"))?.focus();
  }),
);
const slots = computed(() => {
  const first = page.value * PAGE_SIZE;
  // refresh() rebuilds the index after local writes and cross-tab changes.
  void index.value;
  if (tab.value === "manual") return Array.from({ length: PAGE_SIZE }, (_, i) => readSave(first + i));
  if (tab.value === "quick") return [quickSlot.value];
  if (tab.value === "auto") return [readAuto(), ...checkpoints()];
  return removed.value.map((row) => row.save);
});
const rows = computed(() =>
  slots.value.map((blob, i) => {
    const slot = page.value * PAGE_SIZE + i;
    const title =
      tab.value === "quick"
        ? "快速存档"
        : tab.value === "manual"
          ? "存档 " + String(slot + 1).padStart(2, "0")
          : tab.value === "deleted"
            ? "原存档 " + (removed.value[i].slot + 1)
            : i === 0
              ? "自动档"
              : "备份 " + i;
    return { slot, blob, title };
  }),
);
watch(
  [scroll, tab, page, index, edit],
  (_, __, cleanup) => {
    if (scroll.value && tab.value !== "journey") cleanup(followSlot(scroll.value));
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
  tab.value = next;
}
function go(n: number) {
  reset();
  page.value = Math.min(PAGE_COUNT - 1, Math.max(0, n));
  const old = document.activeElement?.closest<HTMLElement>("[data-slot]")?.dataset.slot;
  if (old) focusSlot(page.value * PAGE_SIZE + (Number(old) % PAGE_SIZE));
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
function focusSlot(slot: number) {
  cancelAnimationFrame(focusFrame);
  focusFrame = requestAnimationFrame(() => {
    const row = list.value?.querySelector<HTMLElement>('[data-slot="' + slot + '"]');
    // A long note can be taller than the viewport. Return to its actual
    // control so the next direction key stays at this slot.
    (
      row?.querySelector<HTMLButtonElement>(".primary:enabled") ??
      list.value?.querySelector<HTMLButtonElement>(".primary:enabled") ??
      pager.value
    )?.focus();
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
    if (!props.save?.(slot)) throw new Error("存档失败，请检查存储空间或权限。");
    notice.value = "已存档 " + (slot + 1);
    if (target) focusSlot(slot);
  });
}
function begin(slot: number, target: SaveBlob, action: Edit["action"]) {
  reset();
  note.value = target.note ?? "";
  edit.value = { slot, target, action };
}
function cancel(slot: number) {
  focusSlot(slot);
  reset();
}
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
  if (e.isComposing || transfer.value) return;
  if (
    !edit.value &&
    tab.value === "manual" &&
    (e.key === "PageUp" || e.key === "PageDown") &&
    !(e.target instanceof HTMLInputElement) &&
    (!(e.target instanceof HTMLSelectElement) || e.target === pager.value)
  ) {
    e.preventDefault();
    go(page.value + (e.key === "PageUp" ? -1 : 1));
  }
}
function rename({ slot, target }: Edit) {
  run(() => {
    renameSave(slot, target, note.value);
    notice.value = note.value.trim() ? "备注已保存。" : "备注已清除。";
    focusSlot(slot);
  });
}
function remove({ slot, target }: Edit, title: string) {
  run(() => {
    deleteSave(slot, target);
    notice.value = "已删除" + title + "。";
    nextTick(() => list.value?.querySelector<HTMLButtonElement>(".save-notice button")?.focus());
  });
}

function loadSlot(slot: number, target: SaveBlob, confirm = false) {
  if (tab.value === "manual" && !matchesSlot(slot, target)) return changed();
  if (props.save && !confirm) return begin(slot, target, "load");
  props.load(target);
}
function closeTransfer() {
  transfer.value = false;
  preview.value = null;
  reset();
}
</script>
<template>
  <section class="save-library" ref="list" aria-label="存档管理" @keydown="keyboard">
    <header>
      <h2>{{ title }}</h2>
      <button
        @click="
          transfer = true;
          reset();
        "
      >
        导入与备份</button
      ><button class="close" @click="back">关闭</button>
    </header>
    <div class="save-tabs" data-pad-tabs>
      <button v-for="(label, key) in tabs" :key="key" :aria-pressed="tab === key" @click="selectTab(key)">
        {{ label }}
      </button>
    </div>
    <nav v-if="tab === 'manual'" class="save-pages" aria-label="手动存档翻页">
      <button data-pad-prev aria-label="上一页" :disabled="page === 0" @click="go(page - 1)">‹</button>
      <select ref="pager" :value="page" aria-label="存档页" @change="go(Number(pager?.value))">
        <option v-for="(n, p) in index.counts" :key="p" :value="p">
          {{ p + 1 }} / {{ PAGE_COUNT }} · 已用 {{ n }}/{{ PAGE_SIZE }}
        </option>
      </select>
      <button data-pad-next aria-label="下一页" :disabled="page === PAGE_COUNT - 1" @click="go(page + 1)">
        ›
      </button>
    </nav>
    <div class="save-scroll" ref="scroll">
      <JourneyMap v-if="tab === 'journey'" :load="load" :current="current" />
      <div v-else class="save-grid" data-grid>
        <article
          v-for="({ slot, blob, title: label }, i) in rows"
          :key="tab + slot"
          class="save-row"
          :data-slot="slot"
        >
          <button
            class="primary"
            :class="{ vacant: !blob, latest: tab === 'manual' && recent?.slot === slot }"
            :disabled="!canWrite && !blob"
            :data-action="canWrite ? 'overwrite' : 'load'"
            @click="
              canWrite
                ? blob
                  ? begin(slot, blob, 'overwrite')
                  : saveHere(slot, null)
                : tab === 'deleted'
                  ? undo(removed[i])
                  : blob && loadSlot(slot, blob)
            "
          >
            <b>{{ label }} <em v-if="tab === 'manual' && recent?.slot === slot">最近</em></b>
            <span class="save-picture"
              ><SaveScenery
                v-if="blob"
                :slot="tab === 'manual' ? slot : undefined"
                :manifest="manifest"
                :blob="blob"
            /></span>
            <SaveSummary v-if="blob" :blob="blob" /><span v-else class="empty">空位</span>
            <span class="intent">{{
              tab === "deleted" ? "恢复" : canWrite ? (blob ? "覆盖" : "存档") : blob ? "读档" : ""
            }}</span>
          </button>
          <button
            v-if="blob && tab !== 'deleted'"
            class="save-more"
            :aria-label="label + ' 更多'"
            @click="begin(slot, blob, 'more')"
          >
            ⋯
          </button>
        </article>
        <p v-if="!rows.length">暂无记录</p>
      </div>
    </div>
    <footer>
      <span v-if="notice" role="status" class="save-notice"
        >{{ notice }}
        <button v-if="removed.length && notice.startsWith('已删除')" @click="undo(removed[0])">
          撤销删除
        </button></span
      >
      <span v-else-if="error && !edit && !transfer" role="alert">{{ error }}</span>
      <span v-else>{{
        tab === "deleted"
          ? "恢复至原存档位"
          : canWrite
            ? "选择存档位"
            : tab === "manual"
              ? "选择进度载入"
              : "只读"
      }}</span>
    </footer>
    <dialog
      v-if="transfer"
      v-modal
      class="panel sheet"
      aria-label="导入与备份"
      @cancel.prevent="closeTransfer"
    >
      <h2>导入与备份<button class="close" @click="closeTransfer">关闭</button></h2>
      <button :disabled="checking" @click="input?.click()">{{ checking ? "校验中…" : "导入存档" }}</button>
      <input ref="input" type="file" hidden accept=".json,application/json" @change="selected" />
      <div v-if="preview" class="save-preview">
        <b>导入预览</b><SaveSummary :blob="preview" />
        <p>载入后将更新自动档，保留手动存档。</p>
        <button @click="preview = null">取消</button><button @click="load(preview)">确认载入</button>
      </div>
      <ProfileTransfer v-if="!save" :scenes="scenes" />
      <p v-if="error" role="alert">{{ error }}</p>
    </dialog>
    <dialog
      v-if="edit"
      :key="edit.action"
      v-modal
      class="panel sheet"
      aria-label="存档详情"
      @cancel.prevent="cancel(edit.slot)"
    >
      <h2>{{ tab === "manual" ? "存档 " + (edit.slot + 1) : tabs[tab] }}</h2>
      <div v-if="edit.action === 'overwrite'" class="save-caption">原存档</div>
      <SaveSummary :blob="edit.target" />
      <form v-if="edit.action === 'note'" class="save-edit" @submit.prevent="rename(edit)">
        <input
          autofocus
          type="text"
          aria-label="存档备注"
          placeholder="添加备注，留空可清除"
          v-model="note"
          :maxlength="NOTE_LENGTH"
        />
        {{ note.length }} / {{ NOTE_LENGTH }}<br />
        <button type="button" @click="cancel(edit.slot)">取消</button><button type="submit">保存备注</button>
      </form>
      <div v-else-if="edit.action === 'more'">
        <button autofocus @click="cancel(edit.slot)">返回</button>
        <button v-if="canWrite" @click="loadSlot(edit.slot, edit.target)">读档</button>
        <button v-if="tab === 'manual'" @click="begin(edit.slot, edit.target, 'note')">备注</button>
        <button @click="download(edit.target)">导出</button>
        <button v-if="tab === 'manual'" class="save-danger" @click="begin(edit.slot, edit.target, 'remove')">
          删除
        </button>
      </div>
      <div v-else class="save-confirm">
        <p v-if="edit.action === 'remove'">删除此存档？最近删除只保留 {{ DELETED_LIMIT }} 个。</p>
        <p v-else-if="edit.action === 'load'">载入并替换当前阅读进度？</p>
        <template v-else>
          <template v-if="current">
            <div class="save-caption">当前进度</div>
            <SaveSummary :blob="current" />
          </template>
          <p>覆盖存档？保留备注，旧进度移至备份。</p>
        </template>
        <button autofocus @click="cancel(edit.slot)">取消</button>
        <button v-if="edit.action === 'remove'" @click="remove(edit, '存档 ' + (edit.slot + 1))">
          确认删除
        </button>
        <button v-else-if="edit.action === 'load'" @click="loadSlot(edit.slot, edit.target, true)">
          确认载入
        </button>
        <button v-else @click="saveHere(edit.slot, edit.target)">确认覆盖</button>
      </div>
      <p v-if="error" role="alert">{{ error }}</p>
    </dialog>
  </section>
</template>
