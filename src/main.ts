import { createApp } from "vue";
import App from "./App.vue";
import { installBrowserBack } from "./input/browserBack";
import { ensurePackServiceWorker } from "./output/io/packReader";
import "./styles.css";
import "./output/ui/system.css";

installBrowserBack();

async function boot() {
  if (typeof __PACK_MODE__ !== "undefined" && __PACK_MODE__) {
    await ensurePackServiceWorker();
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
