<script setup lang="ts">
import { vModal } from "./modal";
import SaveLibrary from "./SaveLibrary.vue";
import type { LibraryProps } from "./saveLibraryProps";
defineProps<{ mode: "save" | "load" | "journey"; title: string; back: () => void; library: LibraryProps }>();
</script>

<template>
  <dialog
    v-modal
    @cancel.prevent="back"
    class="overlay save-overlay"
    role="dialog"
    aria-modal="true"
    :aria-label="title"
    @click.stop="back"
  >
    <div class="panel save-panel" @click.stop>
      <SaveLibrary :title="title" :back="back" v-bind="library" :mode="mode" />
    </div>
  </dialog>
</template>
