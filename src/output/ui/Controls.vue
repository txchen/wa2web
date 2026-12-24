<script setup lang="ts">
import { onMounted, onUnmounted, provide, shallowRef } from "vue";
import { useInputPrefs } from "./useInputPrefs";
import { installControls } from "../../input/controller";
import { directions, type InputPrefs } from "../../core/inputPrefs";
import { actionNames, gestureNames } from "../../input/input";
import "./controls.css";

function bindings({ enabled, swipe, keys }: InputPrefs) {
  const gestures = directions
    .filter((dir) => swipe[dir] !== "none")
    .map((dir) => gestureNames[dir] + actionNames[swipe[dir]]);
  const sections = [
    [
      "键盘与鼠标",
      [
        ["单击 / 空格 / 回车 / →", "显示整句、翻页或继续。自动与跳过模式中可暂停。"],
        ["↑ ↓ / 回车", "移动焦点并确认选项。菜单中也可用 Tab 切换。"],
        ["Page Up / Page Down", "翻回上一页或向前阅读。遇到分支会停下，回退后可以重新选择。"],
        ["右键 / 上滚 / " + keys.log.toUpperCase(), "打开历史。滚轮浏览，右键或 Esc 返回。"],
        ["Ctrl + F / ⌘ + F", "在历史中查找台词或角色。回车定位到第一条结果。"],
        ["Esc", "打开菜单或关闭当前窗口。"],
        [(keys.auto + " / " + keys.skip).toUpperCase(), "切换自动阅读或跳过。默认保护未读剧情。"],
        [(keys.hide + " / " + keys.fullscreen).toUpperCase(), "隐藏对白或切换全屏。"],
        [
          (keys.quickSave + " / " + keys.quickLoad).toUpperCase(),
          "快速存档或快速读档。快读前的进度可在「自动与备份」找回。",
        ],
        ["F1 / ?", "查看或关闭操作说明。"],
      ],
    ],
    [
      "触摸",
      [
        ["轻触", "显示整句或继续。点选分支，点声波图标重听。"],
        ["工具栏", "横屏时优先放在右侧黑边。看到「···」时轻触展开，点空白处收起。"],
        ["滑动手势", enabled && gestures.length ? gestures.join("，") + "。" : "已关闭。"],
        ["长按", "按住对白或分支再松手，不会推进或确认选择。"],
        ["快速存读", "在菜单中快速存档或读档。覆盖前的快速存档会移入「自动与备份」。"],
        ["双指缩放", "放大后可单指平移。缩回原大小后恢复滑动手势。"],
        ["长段落", "在正文内滑动查看，或轻触逐页阅读。"],
      ],
    ],
    [
      "手柄",
      [
        ["方向键 / 左摇杆", "移动焦点。左右可调节滑块。松开后再次拨动。"],
        ["A / B", "确认或继续，取消或返回菜单。"],
        ["X / Y", "查看历史或隐藏对白。"],
        ["Start / Back", "打开菜单或查看操作说明。"],
      ],
    ],
  ] as const;
  const [keyboard, touch, pad] = sections;
  return window.matchMedia("(pointer: coarse)").matches ? [touch, keyboard, pad] : sections;
}

const prefs = useInputPrefs();
const guide = shallowRef<HTMLDialogElement>();
function open() {
  const dialog = guide.value;
  if (!dialog || dialog.open) return;
  dialog.showModal();
  dialog.querySelector(".panel")?.scrollTo(0, 0);
}
provide("showGuide", open);
onMounted(() => {
  onUnmounted(installControls(open));
});
</script>

<template>
  <slot />
  <dialog class="controls-guide" aria-labelledby="controls-heading" ref="guide" @click.self="guide?.close()">
    <div class="panel">
      <h2 id="controls-heading">操作说明<button class="close" @click="guide?.close()">关闭</button></h2>
      <section v-for="[name, rows] in bindings(prefs)" :key="name">
        <h3>{{ name }}</h3>
        <dl>
          <div v-for="[keys, text] in rows" :key="keys">
            <dt>{{ keys }}</dt>
            <dd>{{ text }}</dd>
          </div>
        </dl>
      </section>
    </div>
  </dialog>
</template>
