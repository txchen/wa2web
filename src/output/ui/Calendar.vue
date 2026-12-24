<script setup lang="ts">
import { computed, ref, onMounted, onUnmounted } from "vue";
import { calendarFace, digits, weekdays, type CalendarCard } from "../../core/calendar";
import "./calendar.css";

interface Props {
  card: CalendarCard;
  compact?: boolean;
  reduced?: boolean;
}

const props = defineProps<Props>();
const face = computed(() => calendarFace(props.card));
const small = computed(() => props.compact || props.card.mode === 0);
// The ten numeral cells are 40px wide. Cell 10 is empty, the final 32px
// contain the separator. Keep the source pixels on a shared SVG grid.

const cells = computed(() => {
  let x = 0;
  return [...face.value.date].map((char) => {
    const slash = char === "/",
      size = slash ? 32 : 40;
    const left = x,
      source = slash ? 440 : Number(char) * 40;
    x += size;
    return { left, source, size };
  });
});
const ready = ref(false);
let active = true;
onMounted(() => {
  const loaders = [digits, weekdays].map((url) => {
    const image = new Image();
    image.src = url;
    return image.decode();
  });
  Promise.all(loaders).then(
    () => {
      if (active) ready.value = true;
    },
    () => {},
  );
});
onUnmounted(() => {
  active = false;
});
</script>

<template>
  <div
    :key="card.scene + face.date"
    role="status"
    class="story-date"
    :data-compact="small"
    :data-reduced="!!reduced"
  >
    <div
      class="story-date-plate"
      :style="small ? undefined : { backgroundImage: 'url(' + face.background + ')' }"
    >
      <div class="story-date-print">
        <span :class="ready ? 'story-date-accessible' : undefined">{{ face.label }}</span>
        <svg
          v-if="ready"
          :viewBox="'0 0 ' + (face.weekday === undefined ? 384 : 504) + ' 48'"
          aria-hidden="true"
          class="story-date-strip"
        >
          <svg
            v-for="{ left, size, source } in cells"
            :key="left"
            :x="left"
            :width="size"
            height="48"
            :viewBox="source + ' 0 ' + size + ' 48'"
          >
            <image :href="digits" width="472" height="48" />
          </svg>
          <svg
            v-if="face.weekday !== undefined"
            x="400"
            y="8"
            width="104"
            height="32"
            :viewBox="face.weekday * 104 + ' 0 104 32'"
          >
            <image :href="weekdays" width="728" height="32" />
          </svg>
        </svg>
      </div>
    </div>
  </div>
</template>
