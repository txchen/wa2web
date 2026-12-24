import { createApp } from "vue";
import App from "./App.vue";
import { installBrowserBack } from "./input/browserBack";
import "./styles.css";
import "./output/ui/system.css";

installBrowserBack();
const app = createApp(App);
// Native autofocus only runs on the first document load, not on reopened panels.
app.directive("focus", {
  mounted(el: HTMLElement, { value }) {
    if (value !== false) el.focus();
  },
});
app.mount("#root");
