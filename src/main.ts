import { createApp } from "vue";
import App from "./App.vue";
import { installBrowserBack } from "./input/browserBack";
import { reloadInputPrefs } from "./input/input";
import { installHostBridge } from "./output/io/hostBridge";
import { ensurePackServiceWorker } from "./output/io/packReader";
import "./styles.css";
import "./output/ui/system.css";

installBrowserBack();

async function boot() {
  if (
    typeof __PACK_MODE__ !== "undefined" &&
    __PACK_MODE__ &&
    !(typeof __EXTERNAL_SW__ !== "undefined" && __EXTERNAL_SW__)
  ) {
    await ensurePackServiceWorker();
  }
  installHostBridge();
  if (typeof window.__WA2_BEFORE_BOOT__ === "function") {
    try {
      await window.__WA2_BEFORE_BOOT__();
    } catch (err) {
      console.error("Pre-boot hook failed:", err);
    }
    reloadInputPrefs();
  }
  const app = createApp(App);
  // Native autofocus only runs on the first document load, not on reopened panels.
  app.directive("focus", {
    mounted(el: HTMLElement, { value }) {
      if (value !== false) el.focus();
    },
  });
  app.mount("#root");
}

void boot();
