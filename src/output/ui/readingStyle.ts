import type { Settings } from "../io/store";
export type Typography = Pick<
  Settings,
  "textSize" | "fontFamily" | "windowStyle" | "lineSpacing" | "dialogOpacity"
>;

// Preview and scene use the same CSS values. Keep the original two-stop
// gradient at 90% and make the entire panel opaque at the upper limit.
export function readingStyle(s: Typography) {
  const alpha = s.dialogOpacity / 100;
  const contrast = Math.min(1, (1 - alpha) * 10);
  // Custom property URLs resolve against the built stylesheet in /assets/.
  // Resolve from the document first so nested deployments work too.
  const plate = (name: string) =>
    'url("' + new URL("assets/bgs/root/" + name + ".png", document.baseURI).href + '")';
  const serif = '"Songti SC", "SimSun", "Noto Serif SC", "Source Han Serif SC", serif';
  return {
    fontFamily: s.fontFamily === "serif" ? serif : "inherit",
    "--type-ratio": s.textSize / 100,
    "--line-ratio": s.lineSpacing / 100,
    "--dialog-start": alpha + 0.04 * contrast,
    "--dialog-end": alpha - 0.03 * contrast,
    "--classic-alpha": Math.min(1, ((207 / 255) * alpha) / 0.9),
    "--classic-base": plate("sys_00001"),
    "--classic-trim": plate("sys_00000"),
    "--choice-atlas": plate("sys_00200"),
    "--choice-mark": plate("sys_00011"),
  };
}
