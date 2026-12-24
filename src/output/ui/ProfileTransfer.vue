<script setup lang="ts">
import { ref, shallowRef, computed } from "vue";
import { backupProfile, previousProfile, previewProfile, PROFILE_LIMIT, type Preview } from "../io/profile";
import "./profile.css";

const props = defineProps<{ scenes: string[] }>();
const input = shallowRef<HTMLInputElement>();
const busy = ref(false),
  open = ref(false),
  status = ref("");
const preview = shallowRef<Preview | null>(null);
const canUndo = !!previousProfile();
const c = computed(() => preview.value?.counts);
function selected() {
  const file = input.value?.files?.[0];
  if (!file) return;
  input.value!.value = "";
  void prepare("restore", file);
}
async function prepare(action: "download" | "restore" | "undo", file?: File) {
  preview.value = null;
  busy.value = true;
  status.value = "正在校验备份…";
  try {
    if (action === "download") {
      const data = await backupProfile(props.scenes);
      const anchor = document.createElement("a");
      anchor.href = URL.createObjectURL(new Blob([data], { type: "application/json" }));
      anchor.download = "WA2-progress-" + new Date().toISOString().slice(0, 10) + ".json";
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(anchor.href), 30000);
      status.value = "备份已生成，请妥善保存。";
    } else {
      if (file && file.size > PROFILE_LIMIT) {
        status.value = "文件超过 8 MB，请选择本游戏导出的整包备份。";
        return;
      }
      const raw = action === "undo" ? previousProfile() : await file?.text();
      if (!raw) throw new Error();
      preview.value = await previewProfile(raw, props.scenes);
      status.value = "";
    }
  } catch {
    status.value = "校验失败，未修改进度。请检查备份版本、存储权限和剧本资源。";
  } finally {
    busy.value = false;
  }
}

function apply() {
  if (!preview.value) return;
  try {
    preview.value.restore();
    window.location.replace(window.location.pathname);
  } catch {
    preview.value = null;
    status.value = "恢复失败，请检查剩余存储空间，或重新载入备份。";
  }
}
</script>

<template>
  <details class="profile-transfer" @toggle="open = ($event.target as HTMLDetailsElement).open">
    <summary>跨设备备份与恢复</summary>
    <div class="profile-actions">
      <button :disabled="busy" @click="prepare('download')">导出全部进度</button>
      <button :disabled="busy" @click="input?.click()">导入整包</button>
      <button v-if="canUndo" :disabled="busy" @click="prepare('undo')">恢复导入前进度</button>
      <input v-if="open" hidden type="file" ref="input" accept=".json,application/json" @change="selected" />
    </div>
    <div role="status">{{ status }}</div>
    <div v-if="preview && c" class="profile-preview">
      <b>整包预览 · {{ new Date(preview.at).toLocaleString() }}</b>
      <p>
        存档 {{ c.saves }} · 自动备份 {{ c.checkpoints }} · 最近删除 {{ preview.deleted }} · 已读场景
        {{ c.read }} · 通关标记 {{ c.flags }} · 回想 {{ c.gallery }} · 分支 {{ c.decisions }} ·
        {{ c.settings ? "含设置" : "默认设置" }}
      </p>
      <p>确认后将替换本机全部进度并刷新页面。仅保留最近一次恢复前的副本，请先关闭其他游戏标签页。</p>

      <div class="profile-actions">
        <button @click="preview = null">取消</button><button @click="apply">确认替换全部进度</button>
      </div>
    </div>
  </details>
</template>
