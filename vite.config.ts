import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { cpSync, constants } from "node:fs";
import { resolve } from "node:path";
import { returnSites } from "./tools/return_sites.mjs";

export default defineConfig(({ isPreview }) => ({
  // Runtime assets are addressed directly. Vite's public-file index and
  // chokidar would otherwise enumerate tens of thousands of voice clips.
  publicDir: isPreview ? "public" : false,
  plugins: [react(), {
    name: "wa2-static-assets",
    apply: "build",
    writeBundle({ dir }) {
      if (!dir) throw new Error("Missing build directory");
      cpSync("public", dir, { recursive: true, mode: constants.COPYFILE_FICLONE });
    },
  }, {
    name: "wa2-dev-assets",
    configureServer(server) {
      server.middlewares.use((req, _res, next) => {
        if (req.url && /^\/(?:assets\/|data\/|manual\/|favicon\.png\b|app\.webmanifest\b|vorbis-worker-source\.zip\b|third-party-audio\.txt\b)/.test(req.url))
          req.url = "/public" + req.url;
        next();
      });
    },
  }],
  optimizeDeps: { entries: ["index.html"] },
  define: {
    __RETURN_SITES__: JSON.stringify(returnSites(resolve("public/data"))),
  },
  build: {
    chunkSizeWarningLimit: 4096,
  },
  server: {
    watch: { ignored: ["**/public/**"] },
  },
}));
