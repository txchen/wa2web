<script setup lang="ts">
import { ref } from "vue";
import { useInputPrefs } from "./useInputPrefs";
import {
  defaultInputs,
  directions,
  swipeActions,
  shortcuts,
  type InputPrefs,
  type Shortcut,
} from "../../core/inputPrefs";
import { actionNames, gestureNames, saveInputPrefs } from "../../input/input";
import "./input.css";

const alphabet = Array.from("abcdefghijklmnopqrstuvwxyz");

defineProps<{ back: () => void; close: () => void }>();
const prefs = useInputPrefs();
const notice = ref("");
const save = (next: InputPrefs, message = "") => {
  const ok = saveInputPrefs(next);
  notice.value = ok ? message : "浏览器未能保存，本次修改仅在当前页面生效。";
};
const changeKey = (action: Shortcut, key: string) => {
  const conflict = shortcuts.find((other) => other !== action && prefs.value.keys[other] === key);
  const keys = { ...prefs.value.keys, [action]: key };
  if (conflict) keys[conflict] = prefs.value.keys[action];
  save(
    { ...prefs.value, keys },
    conflict ? actionNames[conflict] + " 已换为 " + keys[conflict].toUpperCase() + " 键。" : "",
  );
};
</script>

<template>
  <h2>手势与按键</h2>
  <div class="input-scroll">
    <section aria-label="滑动手势">
      <label class="input-enable"
        >启用滑动手势<input
          v-focus
          type="checkbox"
          :checked="prefs.enabled"
          @change="save({ ...prefs, enabled: ($event.target as HTMLInputElement).checked })"
      /></label>
      <label v-for="dir in directions" :key="dir"
        >{{ gestureNames[dir] }}
        <select
          :disabled="!prefs.enabled"
          :value="prefs.swipe[dir]"
          @change="
            save({ ...prefs, swipe: { ...prefs.swipe, [dir]: ($event.target as HTMLSelectElement).value } })
          "
        >
          <option v-for="action in swipeActions" :key="action" :value="action">
            {{ actionNames[action] }}
          </option>
        </select>
      </label>
    </section>
    <section aria-label="阅读快捷键">
      <h3>阅读快捷键</h3>
      <label v-for="action in shortcuts" :key="action"
        >{{ actionNames[action] }}
        <select
          :value="prefs.keys[action]"
          @change="changeKey(action, ($event.target as HTMLSelectElement).value)"
        >
          <option v-for="key in alphabet" :key="key" :value="key">{{ key.toUpperCase() }}</option>
        </select></label
      >
    </section>
  </div>
  <div role="status" class="input-notice">{{ notice }}</div>
  <footer class="row input-footer">
    <button @click="back">返回设定</button
    ><button @click="save(defaultInputs, '手势与按键已重置。')">重置操作</button
    ><button @click="close">关闭</button>
  </footer>
</template>
