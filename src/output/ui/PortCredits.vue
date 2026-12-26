<script setup lang="ts">
import { shallowRef } from "vue";
import { trapTab } from "../../input/focus";

// Keep attribution visible even when the original manual hasn't been cached.
// The title test checks names, roles, and order against manual/thanks.htm.
const staff = [
  ["破解", "micjil & kid23"],
  ["翻译", "観月ココロ、ヒロ、加藤惠、玖伊緋夜、アギト、二律背反、风雅君、幽煌冥月 Tsubasa、fv、终极答案42"],
  ["校对", "fv、観月ココロ、SL、二律背反、玖伊緋夜、六一、蔷薇の婚礼、beefandman、终极答案42、aya"],
];

defineProps<{ close: () => void; openManual: () => void }>();
const manualLink = shallowRef<HTMLButtonElement>();
defineExpose({ focusManual: () => manualLink.value?.focus() });
</script>

<template>
  <div class="overlay" @click="close" @keydown="trapTab">
    <section
      class="panel port-credits"
      role="dialog"
      aria-modal="true"
      aria-labelledby="port-heading"
      @click.stop
    >
      <header>
        <h2 id="port-heading">移植说明</h2>
        <button data-back v-focus @click="close">关闭</button>
      </header>
      <div class="port-body" tabindex="0">
        <dl>
          <dt>移植开发</dt>
          <dd>
            <a
              href="https://github.com/CharAznable98"
              target="_blank"
              rel="noopener noreferrer"
              title="在新窗口打开 GitHub 主页"
              >CharAznable98</a
            >
          </dd>
          <dt>GitHub</dt>
          <dd>
            <a
              href="https://github.com/CharAznable98/white-album-2-web"
              target="_blank"
              rel="noopener noreferrer"
              title="在新窗口打开 GitHub 仓库"
              >white-album-2-web</a
            >
          </dd>
          <dt>版权所有</dt>
          <dd>© Leaf</dd>
        </dl>
        <p>《WHITE ALBUM 2》原作及素材版权归 Leaf 所有。</p>
        <p>本版本仅供学习使用，请支持正版</p>
        <h3>汉化人员<small>© 2012 CK-GAL</small></h3>
        <dl>
          <div v-for="[role, names] in staff" :key="role">
            <dt>{{ role }}</dt>
            <dd>
              <span v-for="(name, i) in names.split('、')" :key="name"
                >{{ name }}{{ i + 1 < names.split("、").length ? "、" : "" }}</span
              >
            </dd>
          </div>
        </dl>
        <button ref="manualLink" class="port-manual" @click="openManual">
          在中文手册中查看分工 <span aria-hidden="true">›</span>
        </button>
      </div>
    </section>
  </div>
</template>
