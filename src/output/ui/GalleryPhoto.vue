<script setup lang="ts">
import { ref } from "vue";
import type { Picture } from "../io/gallery";
const props = defineProps<{ picture: Picture; onLoaded: (src: string) => void; onRetry: () => void }>();
const state = ref<"loading" | "ready" | "failed">("loading");
const src = ref(props.picture.image);
function retry() {
  props.onRetry();
  state.value = "loading";
  src.value = props.picture.image + "?wa2-retry=" + Date.now();
}
</script>

<template>
  <div class="album-frame">
    <img
      :alt="picture.name"
      :src="src"
      :hidden="state !== 'ready'"
      @load="
        state = 'ready';
        onLoaded(src);
      "
      @error="state = 'failed'"
    />
    <div v-if="state !== 'ready'" role="status">
      <template v-if="state === 'loading'">正在加载图片…</template
      ><template v-else>图片加载失败<button @click="retry">重新加载</button></template>
    </div>
  </div>
</template>
