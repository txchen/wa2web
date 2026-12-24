<script setup lang="ts">
import { trapTab } from "../../input/focus";
import SaveLibrary from "./SaveLibrary.vue";
import type { LibraryProps } from "./saveLibraryProps";
defineProps<{ mode: "save" | "load" | "journey"; title: string; back: () => void; library: LibraryProps }>();
</script>

<template>
  <div
    class="overlay save-overlay"
    role="dialog"
    aria-modal="true"
    :aria-label="title"
    @keydown="trapTab"
    @click.stop="back"
  >
    <div class="panel save-panel" @click.stop>
      <h2>{{ title }}<button class="close" v-focus @click="back">关闭</button></h2>
      <SaveLibrary v-bind="library" :mode="mode" />
    </div>
  </div>
</template>
