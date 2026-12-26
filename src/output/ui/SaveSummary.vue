<script setup lang="ts">
import { computed } from "vue";
import type { SaveBlob } from "../io/store";
const { blob } = defineProps<{ blob: SaveBlob }>();
const chapter = computed(() =>
  blob.scene < "2001" ? "IC" : blob.scene < "3001" ? "CC" : blob.scene < "5000" ? "Coda" : "追加",
);
const date = computed(() => new Date(blob.at));
</script>

<template>
  <span class="chapter">{{ chapter }} · {{ blob.scene }}</span
  ><strong v-if="blob.note" class="save-note">{{ blob.note }}</strong>
  <span class="save-excerpt">{{ blob.route ? blob.label : "旧存档 · 从场景开头载入" }}</span>
  <small>{{ isNaN(date.valueOf()) ? blob.at : date.toLocaleString() }}</small>
</template>
