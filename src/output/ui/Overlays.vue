<script setup lang="ts">
import { ref, computed, shallowRef, onUnmounted, nextTick } from "vue";
import SettingRange from "./SettingRange.vue";
import { readingStyle } from "./readingStyle";
import { audio } from "../audio/audio";
import { soundUrl, voiceUrl, type Manifest } from "../io/manifest";
import { DEFAULT_SETTINGS, type Settings } from "../io/store";
import { trapTab } from "../../input/focus";
import InputSettings from "./InputSettings.vue";
import { performers } from "../../core/voiceMix";

const percent = (n: number) => n + "%";
const volume = (n: number) => percent(Math.round(n * 100));

const props = defineProps<{
  manifest: Manifest | null;
  settings: Settings;
  onChange: (s: Settings) => void;
  onClose: () => void;
}>();
const inputs = ref(false);
const openInputs = shallowRef<HTMLButtonElement>();
function back() {
  inputs.value = false;
  nextTick(() => openInputs.value?.focus());
}
function onKey(e: KeyboardEvent) {
  if (e.key === "Escape") props.onClose();
}
window.addEventListener("keydown", onKey);
onUnmounted(() => window.removeEventListener("keydown", onKey));
const s = computed(() => props.settings);
const set = (patch: Partial<Settings>) => {
  const next = { ...props.settings, ...patch };
  props.onChange(next);
  audio.volumes = { bgm: next.bgm, se: next.se, voice: next.voice };
  audio.applyVolumes();
};

function sampleSe() {
  const url = props.manifest && soundUrl(props.manifest, "root", 8159);
  if (url) void audio.playSe(url);
}
function sampleVoice() {
  const url = voiceUrl(props.manifest?.sound.sample);
  if (url) void audio.playVoice(url);
}
function changeVoice(id: (typeof performers)[number][0], e: Event) {
  const level = (e.target as HTMLInputElement).valueAsNumber;
  const voiceMix = { ...props.settings.voiceMix };
  if (level === 1) delete voiceMix[id];
  else voiceMix[id] = level;
  set({ voiceMix });
}
</script>

<template>
  <div class="overlay" @click="onClose" @keydown="trapTab">
    <div
      class="panel settings-panel"
      role="dialog"
      aria-modal="true"
      aria-label="设定"
      v-focus
      tabindex="-1"
      @click.stop
    >
      <InputSettings v-if="inputs" :back="back" :close="onClose" />
      <template v-else>
        <h2>设定</h2>
        <div class="settings-scroll">
          <section aria-label="阅读外观">
            <div
              class="reading-preview"
              :class="{ 'classic-window': s.windowStyle === 'classic' }"
              role="group"
              aria-label="阅读预览"
              :style="{ ...readingStyle(s), backgroundImage: 'url(assets/bgs/root/T0000.png)' }"
            >
              <div class="preview-card">
                <div class="window-plate" aria-hidden="true" />
                {{ "「啊…」\n终于，还是下起来了。" }}
              </div>
            </div>
            <div class="slider" role="group" aria-label="阅读样式">
              <span>样式</span>
              <div class="tabs" data-pad-tabs>
                <button :aria-pressed="s.windowStyle === 'modern'" @click="set({ windowStyle: 'modern' })">
                  现代
                </button>
                <button :aria-pressed="s.windowStyle === 'classic'" @click="set({ windowStyle: 'classic' })">
                  原版
                </button>
              </div>
            </div>
            <SettingRange
              :value="s"
              :set="set"
              setting="textSize"
              id="reading-size"
              label="阅读字号"
              :bounds="[90, 150, 5]"
              :show="percent"
            />
            <div class="slider" role="group" aria-label="阅读字体">
              <span>字体</span>
              <div class="tabs" data-pad-tabs>
                <button :aria-pressed="s.fontFamily === 'sans'" @click="set({ fontFamily: 'sans' })">
                  系统黑体
                </button>
                <button :aria-pressed="s.fontFamily === 'serif'" @click="set({ fontFamily: 'serif' })">
                  宋体
                </button>
              </div>
            </div>
            <SettingRange
              :value="s"
              :set="set"
              setting="lineSpacing"
              label="正文行距"
              :bounds="[90, 150, 5]"
              :show="percent"
            />
            <SettingRange
              :value="s"
              :set="set"
              setting="dialogOpacity"
              label="不透明度"
              :bounds="[40, 100, 5]"
              :show="percent"
            />
          </section>
          <section aria-label="播放">
            <h3>播放</h3>
            <SettingRange
              :value="s"
              :set="set"
              setting="textSpeed"
              label="文字速度"
              :bounds="[4, 48, 2]"
              :show="(n) => n + ' 字/秒'"
            />
            <SettingRange
              :value="s"
              :set="set"
              setting="autoDelay"
              label="自动间隔"
              :bounds="[400, 3000, 100]"
              :show="(n) => n / 1000 + ' 秒'"
            />
            <div class="slider">
              <label for="timed-dialogue">跟随演出节奏</label>
              <input
                type="checkbox"
                id="timed-dialogue"
                :checked="s.timedDialogue"
                @change="set({ timedDialogue: ($event.target as HTMLInputElement).checked })"
              />
            </div>

            <div class="slider">
              <label for="skip-unread">允许跳过未读剧情</label>
              <input
                type="checkbox"
                id="skip-unread"
                :checked="s.skipUnread"
                @change="set({ skipUnread: ($event.target as HTMLInputElement).checked })"
              />
            </div>
            <h3>声音</h3>
            <p v-if="!audio.supported" role="status" class="dim">
              当前浏览器不支持 Web Audio，剧情语音、音乐与音效不可用。
            </p>
            <SettingRange
              :value="s"
              :set="set"
              setting="bgm"
              label="BGM"
              :bounds="[0, 1, 0.05]"
              :show="volume"
            />
            <SettingRange
              :value="s"
              :set="set"
              setting="voice"
              label="语音"
              :bounds="[0, 1, 0.05]"
              :show="volume"
            />
            <SettingRange
              :value="s"
              :set="set"
              setting="se"
              label="音效"
              :bounds="[0, 1, 0.05]"
              :show="volume"
            />

            <div class="row">
              <button :disabled="!audio.supported" @click="sampleSe">试听音效</button>
              <button :disabled="!audio.supported" @click="sampleVoice">试听语音</button>
            </div>
            <details class="voice-mixer">
              <summary>分角色音量</summary>
              <div v-for="[id, name] in performers" :key="id" class="slider">
                <label :for="'voice-role-' + id">{{ name }}</label>
                <input
                  type="range"
                  :id="'voice-role-' + id"
                  min="0"
                  max="1"
                  step=".05"
                  :value="s.voiceMix[id] ?? 1"
                  :aria-valuetext="volume(s.voiceMix[id] ?? 1)"
                  @input="changeVoice(id, $event)"
                />
                <output :for="'voice-role-' + id">{{ volume(s.voiceMix[id] ?? 1) }}</output>
              </div>
              <button @click="set({ voiceMix: {} })">重置角色音量</button>
            </details>
          </section>
        </div>
        <footer class="row input-footer">
          <button ref="openInputs" @click="inputs = true">手势与按键</button>
          <button @click="set(DEFAULT_SETTINGS)">恢复默认</button>
          <button @click="onClose">关闭</button>
        </footer>
      </template>
    </div>
  </div>
</template>
