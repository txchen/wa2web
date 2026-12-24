<script setup lang="ts">
import { shallowRef, onUnmounted } from "vue";
import { currentLoads, observeLoads, type LoadFailure } from "../io/loadStatus";
import "./load-indicator.css";

const labels = { voice: "语音", image: "画面", script: "场景", movie: "影片" };
const failures: Record<LoadFailure, string> = {
  offline: "离线",
  timeout: "加载超时",
  network: "网络异常",
  missing: "资源缺失",
  blocked: "播放受限",
  unsupported: "浏览器不支持",
  integrity: "校验失败",
  decode: "解码失败",
  unknown: "加载失败",
};

defineProps<{ hidden: boolean }>();
const loads = shallowRef(currentLoads());
onUnmounted(
  observeLoads(() => {
    loads.value = currentLoads();
  }),
);
</script>

<template>
  <div v-if="!hidden && loads.length" class="load-indicator">
    <div
      v-for="{ id, kind, failure, path, retry, fraction } in loads"
      :key="id"
      class="load-row"
      :data-kind="kind"
      :data-failure="failure"
    >
      <template v-if="failure">
        <span role="status" :title="path">{{ labels[kind] }} · {{ failures[failure] }}</span>
        <button v-if="retry" type="button" :aria-label="'重试' + labels[kind]" @click.stop="retry()">
          重试
        </button>
      </template>
      <template v-else>
        <svg
          viewBox="0 0 20 20"
          width="17"
          height="17"
          aria-hidden="true"
          :class="fraction === undefined ? 'load-spin' : undefined"
        >
          <circle cx="10" cy="10" r="8" opacity=".25" />
          <circle cx="10" cy="10" r="8" pathLength="100" :stroke-dasharray="(fraction ?? 28) + ' 100'" />
        </svg>
        <span role="progressbar" :aria-label="labels[kind] + '加载中'" :aria-valuenow="fraction"
          >{{ labels[kind] }}{{ fraction === undefined ? "加载中" : " " + fraction + "%" }}</span
        >
      </template>
    </div>
  </div>
</template>
