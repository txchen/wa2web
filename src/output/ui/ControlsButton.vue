<script setup lang="ts">
import { inject } from "vue";
defineProps<{ icon?: boolean }>();
const open = inject<() => void>("showGuide")!;
</script>

<template>
  <button type="button" @click="open" aria-haspopup="dialog" aria-keyshortcuts="F1" aria-label="操作说明">
    <svg v-if="icon" viewBox="0 0 24 24">
      <circle cx="12" cy="12" r="9.5" />
      <path d="M9 9a3 3 0 1 1 4.8 2.4Q12 12.6 12 14m0 3v.15" />
    </svg>
    <template v-else>操作说明</template>
  </button>
</template>
