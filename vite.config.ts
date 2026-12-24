import { defineConfig } from "vite-plus";
import vue from "@vitejs/plugin-vue";
import { cpSync, constants } from "node:fs";
import { resolve } from "node:path";
import { returnSites } from "./tools/return_sites.mjs";

export default defineConfig(({ command, isPreview }) => ({
  // Runtime assets are addressed directly. Vite's public-file index and
  // chokidar would otherwise enumerate tens of thousands of voice clips.
  publicDir: command === "build" || isPreview ? "public" : false,
  base: process.env.WA2_PACK_BUILD === "1" ? "./" : "/",
  test: { include: ["tests/**/*.test.ts"], environment: "node", silent: false },
  worker: { format: "es" },
  // Keep existing media, styles and unrelated legacy sources out of formatting.
  fmt: {
    printWidth: 110,
    ignorePatterns: [
      "public/**",
      "dist/**",
      "dist-pack/**",
      ".work/**",
      "docs/**",
      "*.md",
      "src/**/*.css",
      "src/core/**",
      "src/output/audio/**",
      "src/output/video/**",
      "src/output/io/**",
      "tools/**",
      "index.html",
    ],
  },
  lint: {
    ignorePatterns: ["public/**", "dist/**", "dist-pack/**", ".work/**"],
    rules: {
      // Save snapshots deliberately omit transient fields via rest destructuring.
      "no-unused-vars": ["error", { ignoreRestSiblings: true }],
    },
    overrides: [
      {
        // Explicit control ranges are the script and save sanitizers' contract.
        files: ["src/core/text.ts", "src/output/io/store.ts", "tools/test_story.mjs"],
        rules: { "no-control-regex": "off" },
      },
      {
        // Assigning a canvas its own width resets the backing surface.
        files: [
          "tools/test_idle.mjs",
          "tools/test_partial_stage.mjs",
          "tools/test_slide_history.mjs",
          "tools/test_wipe_pixels.mjs",
        ],
        rules: { "no-self-assign": "off" },
      },
    ],
  },
  plugins: [
    vue({ template: { transformAssetUrls: false } }),
    {
      name: "wa2-static-assets",
      apply: "build",
      writeBundle({ dir }) {
        if (!dir) throw new Error("Missing build directory");
        if (process.env.WA2_PACK_BUILD === "1") return;
        cpSync("public", dir, { recursive: true, mode: constants.COPYFILE_FICLONE });
      },
    },
    {
      name: "wa2-dev-assets",
      configureServer(server) {
        server.middlewares.use((req, _res, next) => {
          if (
            req.url &&
            /^\/(?:assets\/|data\/|manual\/|favicon\.png\b|app\.webmanifest\b|vorbis-worker-source\.zip\b|third-party-audio\.txt\b)/.test(
              req.url,
            )
          )
            req.url = "/public" + req.url;
          next();
        });
      },
    },
  ],
  optimizeDeps: { entries: ["index.html"] },
  define: {
    __RETURN_SITES__: JSON.stringify(returnSites(resolve("public/data"))),
    __PACK_MODE__: JSON.stringify(process.env.WA2_PACK_BUILD === "1"),
    __EXTERNAL_SW__: JSON.stringify(process.env.WA2_EXTERNAL_SW === "1"),
  },
  build: {
    // Resolve CSS URLs against public/, but let wa2-static-assets copy the tree once.
    copyPublicDir: false,
    chunkSizeWarningLimit: 4096,
  },
  server: {
    watch: { ignored: ["**/public/**"] },
  },
}));
