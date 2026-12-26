<script setup lang="ts">
import { ref } from "vue";
import { useInputPrefs } from "./useInputPrefs";
import { directions, swipeActions, shortcuts, type InputPrefs, type Shortcut } from "../../core/inputPrefs";
import { actionNames, gestureNames, saveInputPrefs } from "../../input/input";
import "./input.css";

const alphabet = Array.from("abcdefghijklmnopqrstuvwxyz");

const props = defineProps<{ result: (ok: boolean) => void }>();
const prefs = useInputPrefs();
const notice = ref("");
const save = (next: InputPrefs, message = "") => {
  const ok = saveInputPrefs(next);
  props.result(ok);
  notice.value = message;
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
  <div class="input-scroll">
    <section aria-label="鼠标与手柄">
      <h3>鼠标与手柄</h3>
      <label
        >鼠标右键<select
          :value="prefs.rightClick"
          @change="
            save({
              ...prefs,
              rightClick: ($event.target as HTMLSelectElement).value as InputPrefs['rightClick'],
            })
          "
        >
          <option value="hide">隐藏或恢复对白</option>
          <option value="menu">打开菜单</option>
        </select></label
      >
      <label
        >手柄提示<select
          :value="prefs.prompts"
          @change="
            save({ ...prefs, prompts: ($event.target as HTMLSelectElement).value as InputPrefs['prompts'] })
          "
        >
          <option value="xbox">Xbox</option>
          <option value="ps">PlayStation</option>
          <option value="switch">Switch</option>
          <option value="position">通用</option>
        </select></label
      >
      <p>下方按键确认 · 按住右肩键或 Ctrl 跳过</p>
      <label class="input-enable"
        >启用滑动手势<input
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
</template>
