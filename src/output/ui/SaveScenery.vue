<script setup lang="ts">
import { loadThumbnail } from "../io/thumbnails";
import { computed, ref, watchEffect } from "vue";
import type { SaveBlob } from "../io/store";
import { sceneryPreview, type Manifest } from "../io/manifest";
import { unavailableThumbnail } from "../video/imageCache";
const { blob, manifest, slot } = defineProps<{ blob: SaveBlob; manifest?: Manifest; slot?: number }>();
const thumbnail = ref("");
watchEffect((cleanup) => {
  thumbnail.value = "";
  if (slot === undefined) return;
  let live = true,
    url = "";
  cleanup(() => {
    live = false;
    if (url) URL.revokeObjectURL(url);
  });
  void loadThumbnail(slot, blob.at).then((image) => {
    if (live && image) thumbnail.value = url = URL.createObjectURL(image);
  });
});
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
  <img v-if="thumbnail" :src="thumbnail" alt="" @error="thumbnail = ''" />
  <img
    v-else-if="preview"
    :key="preview.url"
    alt=""
    :src="preview.url"
    loading="lazy"
    decoding="async"
    @error="failed"
  />
</template>
