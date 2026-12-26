<script setup lang="ts">
import { computed } from "vue";
import type { Settings } from "../io/store";
type RangeKey =
  | "textSize"
  | "lineSpacing"
  | "dialogOpacity"
  | "bgm"
  | "voice"
  | "se"
  | "textSpeed"
  | "autoDelay";
const props = defineProps<{
  setting: RangeKey;
  label: string;
  bounds: [number, number, number];
  value: Settings;
  set: (change: Partial<Settings>) => void;
  show: (n: number) => string;
  id?: string;
}>();
const control = computed(() => props.id ?? "setting-" + props.setting);
const display = computed(() => props.show(props.value[props.setting]));
</script>

<template>
  <div class="slider">
    <label :for="control">{{ label }}</label>
    <input
      type="range"
      :id="control"
      :min="bounds[0]"
      :max="bounds[1]"
      :step="bounds[2]"
      :value="value[setting]"
      :style="{ '--fill': (100 * (value[setting] - bounds[0])) / (bounds[1] - bounds[0]) + '%' }"
      :aria-valuetext="display"
      @input="set({ [setting]: ($event.target as HTMLInputElement).valueAsNumber })"
    />
    <output :for="control">{{ display }}</output>
  </div>
</template>
