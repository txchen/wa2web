<script setup lang="ts">
import { ref, shallowRef, onUnmounted } from "vue";
import { trapTab } from "../../input/focus";
const pages = [
  ["first", "本作概况"],
  ["spec", "运行环境"],
  ["setup", "汉化使用说明"],
  ["game", "推荐攻略顺序"],
  ["scenario1", "杂志短篇"],
  ["scenario2", "IC 特典小说"],
  ["scenario3", "Twinkle Snow 梦想"],
  ["scenario4", "祭典前～二人的24小时"],
  ["scenario5", "祭典后～雪菜30分钟"],
  ["scenario6", "CC 特典小说"],
  ["scenario7", "舞台下的物语"],
  ["scenario8", "一泊二日的凯旋"],
  ["thanks", "汉化人员"],
];

const props = defineProps<{ onClose: () => void; initialPage?: "first" | "thanks" }>();
const page = ref<string>(props.initialPage ?? "first");
const index = shallowRef<HTMLSelectElement>();
const close = shallowRef<HTMLButtonElement>();
function onKey(e: KeyboardEvent) {
  if (e.key === "Escape") props.onClose();
}
window.addEventListener("keydown", onKey);
onUnmounted(() => window.removeEventListener("keydown", onKey));
function loaded(e: Event) {
  // Original pages use fixed 600px tables and images. Adapt each
  // loaded document without rewriting any files from the manual.
  const doc = (e.currentTarget as HTMLIFrameElement).contentDocument;
  if (!doc) return;
  const style = doc.createElement("style");
  style.textContent = `
              html { overflow-wrap:anywhere; overscroll-behavior:contain; }
              body > div { max-width:100%; margin-inline:auto; }
              img { max-width:100%; height:auto; }
              table { width:100%; table-layout:fixed; }
              col, td, th { width:auto; }
              td, th { overflow-wrap:anywhere; white-space:normal; }
              body, td, th, body > div { font-size:16px !important; line-height:1.65; }
            `;
  doc.head.append(style);
  doc.documentElement.lang = "zh-CN";
  // A 24-space signature indent in the original novel is wider
  // than a phone. Shorten decorative indentation in the viewer.
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const value = node.nodeValue;
    if (value && /\u3000{8,}/.test(value)) node.nodeValue = value.replace(/\u3000{8,}/g, "　　");
  }
  doc.querySelectorAll("a[href]").forEach((a) => {
    a.setAttribute("target", "_blank");
    a.setAttribute("rel", "noopener noreferrer");
  });
  doc.addEventListener("keydown", (event) => {
    if (event.key === "Escape") close.value?.click();
    if (event.key !== "Tab") return;
    const links = doc.querySelectorAll("a[href]");
    if (links.length && doc.activeElement !== links[event.shiftKey ? 0 : links.length - 1]) return;
    event.preventDefault();
    (event.shiftKey ? close : index).value?.focus();
  });
}
</script>

<template>
  <div class="overlay" @keydown="trapTab">
    <div class="panel manual-panel" role="dialog" aria-modal="true" aria-label="手册">
      <header>
        <h2>中文手册</h2>
        <select data-pad-tabs aria-label="手册目录" ref="index" v-model="page">
          <option v-for="[id, title] in pages" :key="id" :value="id">{{ title }}</option>
        </select>
        <button data-back ref="close" v-focus @click="onClose">关闭</button>
      </header>
      <iframe :key="page" title="手册正文" :src="'manual/' + page + '.htm'" @load="loaded" />
    </div>
  </div>
</template>
