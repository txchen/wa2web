<script setup lang="ts">
import { ref, onUnmounted } from "vue";
const dots = ref("");
const timer = setInterval(() => {
  dots.value = dots.value.length >= 3 ? "" : dots.value + ".";
}, 400);
onUnmounted(() => clearInterval(timer));
</script>

<template>
  <div class="boot">载入中{{ dots }}</div>
</template>
