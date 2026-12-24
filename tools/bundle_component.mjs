import { build } from "vite-plus";
import vue from "@vitejs/plugin-vue";

// Run isolated SFC probes through the same compiler as the app, without copying media.
export async function bundleComponent(entry) {
  const id = process.cwd() + "/component-probe.js";
  const bundles = await build({
    configFile: false,
    publicDir: false,
    logLevel: "error",
    plugins: [vue(), {
      name: "component-probe",
      resolveId(source) { if (source === id) return id; },
      load(source) { if (source === id) return entry; },
    }],
    build: { write: false, lib: { entry: id, name: "Probe", formats: ["iife"] } },
    // Library mode otherwise leaves process.env.NODE_ENV for the host to define.
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
  });
  const { output } = Array.isArray(bundles) ? bundles[0] : bundles;
  return output.map(file => ({ path: file.fileName, text: file.code ?? file.source }));
}
