<script setup lang="ts">
import { computed } from "vue";
import type { SaveBlob } from "../io/store";
import { sceneryPreview, type Manifest } from "../io/manifest";
import { unavailableThumbnail } from "../video/imageCache";
const { blob, manifest } = defineProps<{ blob: SaveBlob; manifest?: Manifest }>();
const preview = computed(() => {
  const name = blob.bg ?? blob.bgStems?.[0];
  return name && manifest && sceneryPreview(manifest, blob.scene, name);
});
function failed(e: Event) {
  if (!preview.value) return;
  const { url, original } = preview.value;
  const img = e.currentTarget as HTMLImageElement;
  if (img.getAttribute("src") === url && url !== original) unavailableThumbnail(url);
  if (!navigator.onLine && img.getAttribute("src") !== original) img.src = original;
  else img.hidden = true;
}
</script>

<template>
  <img
    v-if="preview"
    :key="preview.url"
    alt=""
    :src="preview.url"
    loading="lazy"
    decoding="async"
    @error="failed"
  />
</template>
