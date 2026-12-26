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
    if (!(await ensurePackServiceWorker())) {
      const message = document.createElement("div");
      message.className = "load-row";
      message.setAttribute("role", "alert");
      message.textContent = "资源包初始化失败，请检查网络和浏览器的 Service Worker 支持。";
      const retry = document.createElement("button");
      retry.textContent = "重试";
      retry.onclick = () => location.reload();
      message.append(retry);
      document.getElementById("root")!.replaceChildren(message);
      return;
    }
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
