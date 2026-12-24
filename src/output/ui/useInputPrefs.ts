import { shallowRef, onUnmounted } from "vue";
import { getInputPrefs, subscribeInputPrefs } from "../../input/input";

export function useInputPrefs() {
  const prefs = shallowRef(getInputPrefs());
  onUnmounted(
    subscribeInputPrefs(() => {
      prefs.value = getInputPrefs();
    }),
  );
  return prefs;
}
