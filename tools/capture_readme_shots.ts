import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdir, stat } from "node:fs/promises";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Page } from "playwright-core";
import type { Manifest } from "../src/core/media.ts";
import { bgUrl } from "../src/output/io/manifest.ts";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const OUT_DIR = join(REPO_ROOT, "docs/screenshots");
const VIEWPORT = { width: 1280, height: 720 };

function findChromiumExecutable(): string | undefined {
  const candidates = [
    process.env.CHROME,
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ].filter((p): p is string => Boolean(p));
  for (const p of candidates) if (existsSync(p)) return p;
  const cacheDir = join(homedir(), ".cache/ms-playwright");
  if (existsSync(cacheDir)) {
    const dirs = readdirSync(cacheDir)
      .filter((d) => d.startsWith("chromium-"))
      .sort()
      .reverse();
    for (const d of dirs) {
      const bin = join(cacheDir, d, "chrome-linux64/chrome");
      if (existsSync(bin)) return bin;
    }
  }
  return undefined;
}

function getFreePort(): Promise<number> {
  return new Promise((resolvePort, rejectPort) => {
    const srv = createServer();
    srv.unref();
    srv.on("error", rejectPort);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (!addr || typeof addr === "string") {
        srv.close();
        rejectPort(new Error("Could not allocate local port"));
        return;
      }
      const port = addr.port;
      srv.close(() => resolvePort(port));
    });
  });
}

async function startDevServer(port: number) {
  const vpBin = join(REPO_ROOT, "node_modules/.bin/vp");
  const child = spawn(vpBin, ["dev", "--host", "127.0.0.1", "--port", String(port), "--strictPort"], {
    cwd: REPO_ROOT,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const baseUrl = `http://127.0.0.1:${port}/`;

  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(baseUrl);
      if (res.ok) {
        return {
          baseUrl,
          close: () =>
            new Promise<void>((resolveClose) => {
              child.once("exit", () => resolveClose());
              child.kill("SIGTERM");
              setTimeout(() => {
                if (!child.killed) child.kill("SIGKILL");
                resolveClose();
              }, 3000);
            }),
        };
      }
    } catch {
      /* server still booting */
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  child.kill("SIGKILL");
  throw new Error(`Timed out waiting for Vite dev server on ${baseUrl}`);
}

function encodePngToWebp(pngBytes: Buffer, outPath: string, quality = 82): Promise<void> {
  const bin = process.env.FFMPEG || "ffmpeg";
  return new Promise((resolveEnc, rejectEnc) => {
    const child = spawn(
      bin,
      [
        "-y",
        "-v",
        "error",
        "-f",
        "image2pipe",
        "-vcodec",
        "png",
        "-i",
        "-",
        "-c:v",
        "libwebp",
        "-quality",
        String(quality),
        "-compression_level",
        "6",
        outPath,
      ],
      { stdio: ["pipe", "ignore", "pipe"] },
    );
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on("error", rejectEnc);
    child.on("exit", (code) => {
      if (code === 0) resolveEnc();
      else rejectEnc(new Error(`${bin} WebP encode failed (${code}): ${stderr.trim()}`));
    });
    child.stdin.end(pngBytes);
  });
}

async function saveShot(page: Page, filename: string, quality = 82) {
  const outPath = join(OUT_DIR, filename);
  const png = await page.screenshot({ type: "png" });
  await encodePngToWebp(png, outPath, quality);
  const st = await stat(outPath);
  console.log(`Captured ${filename} (${(st.size / 1024).toFixed(1)} KiB)`);
}

async function waitImagesLoaded(page: Page, selector = "img") {
  await page.waitForFunction(
    (sel) => {
      const imgs = [...document.querySelectorAll<HTMLImageElement>(sel)];
      return imgs.length > 0 && imgs.every((img) => img.complete && img.naturalWidth > 0);
    },
    selector,
    { timeout: 15_000 },
  );
}

async function waitGameIdle(page: Page) {
  await page.waitForFunction(
    () => {
      const g = window as unknown as {
        __wa2?: { line?: string | null; choices?: number; reveal?: number; textLen?: number };
      };
      const spinner = document.querySelector(".load-pill, .buffering");
      if (spinner) return false;
      if (!g.__wa2) return false;
      if ((g.__wa2.choices ?? 0) > 0) return true;
      return Boolean(g.__wa2.line && g.__wa2.reveal === g.__wa2.textLen);
    },
    { timeout: 20_000 },
  );
  // Wait two animation frames so canvas redraw completes cleanly.
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
}

async function advanceUntil(
  page: Page,
  predicate: (arg: string) => boolean,
  arg = "",
  maxSteps = 400,
): Promise<void> {
  for (let i = 0; i < maxSteps; i++) {
    const done = await page.evaluate(predicate, arg);
    if (done) return;
    const isMovie = await page.evaluate(
      () => Boolean((window as unknown as { __wa2?: { movie?: unknown } }).__wa2?.movie),
    );
    if (isMovie) {
      await page.keyboard.press("Escape");
      await page.waitForTimeout(80);
    } else {
      await page.keyboard.press("Space");
      await page.waitForTimeout(20);
    }
  }
  throw new Error(`advanceUntil timed out after ${maxSteps} steps (arg=${arg})`);
}

async function captureSaveFromScene(
  page: Page,
  baseUrl: string,
  scene: string,
  targetLineMatch: string,
  slotIndex: number,
  note: string,
) {
  await page.goto(`${baseUrl}#scene=${scene}`, { waitUntil: "domcontentloaded" });
  await waitGameIdle(page);
  await advanceUntil(
    page,
    (needle) => {
      const g = window as unknown as { __wa2?: { reveal?: number; textLen?: number } };
      const text = document.querySelector(".dialogue")?.textContent ?? "";
      return text.includes(needle) && g.__wa2?.reveal === g.__wa2?.textLen;
    },
    targetLineMatch,
    300,
  );
  await waitGameIdle(page);
  // Promote current autosave (real validated SaveBlob) into manual slot with note.
  await page.evaluate(
    ({ slot, text }) => {
      const raw = localStorage.getItem("wa2.save.auto");
      if (!raw) throw new Error("Missing wa2.save.auto");
      const blob = JSON.parse(raw);
      blob.note = text;
      localStorage.setItem(`wa2.save.${slot}`, JSON.stringify(blob));
    },
    { slot: slotIndex, text: note },
  );
}

async function main() {
  await mkdir(OUT_DIR, { recursive: true });
  const manifest = JSON.parse(readFileSync(join(REPO_ROOT, "public/data/manifest.json"), "utf8")) as Manifest;

  // Curated spoiler-safe gallery showcase: 8 distinct base IC CGs (2 complete unclipped 4-col rows).
  const icCgIds = [
    "v100100",
    "v100200",
    "v100300",
    "v100400",
    "v100500",
    "v100600",
    "v100700",
    "v101100",
  ].filter((id) => manifest.bgs.ic?.includes(id));
  const seededGallery = icCgIds
    .map((id) => {
      const url = bgUrl(manifest, "ic", id);
      return url ? `ic|${url}` : null;
    })
    .filter((x): x is string => Boolean(x));

  const port = await getFreePort();
  const server = await startDevServer(port);
  const browser = await chromium.launch({
    executablePath: findChromiumExecutable(),
    args: ["--mute-audio", "--autoplay-policy=no-user-gesture-required"],
  });

  try {
    const context = await browser.newContext({
      viewport: VIEWPORT,
      deviceScaleFactor: 1,
      reducedMotion: "reduce",
    });
    const page = await context.newPage();

    // Seed clean defaults (instant reveal via reducedMotion, flag 1 unlocked for 2003 2-choice,
    // startup movie marked seen so title screen opens cleanly without autoplay modal).
    await page.goto(server.baseUrl, { waitUntil: "domcontentloaded" });
    await page.evaluate((galleryItems) => {
      localStorage.clear();
      localStorage.setItem("wa2.flags", JSON.stringify([0, 1, 3, 21]));
      localStorage.setItem("wa2.startup", "0");
      localStorage.setItem("wa2.gallery.v1", JSON.stringify(galleryItems));
    }, seededGallery);

    // 1. Title screen (01-title.webp) — normal motion so snow canvas renders flakes cleanly.
    const titleCtx = await browser.newContext({
      viewport: VIEWPORT,
      deviceScaleFactor: 1,
    });
    const titlePage = await titleCtx.newPage();
    await titlePage.goto(server.baseUrl, { waitUntil: "networkidle" });
    await titlePage.waitForSelector(".title-bg", { timeout: 15_000 });
    await waitImagesLoaded(titlePage, ".title-bg, .title-logo, .title-credit");
    await titlePage.waitForTimeout(1100); // let snowflakes populate across the sky
    await saveShot(titlePage, "01-title.webp", 80);
    await titleCtx.close();

    // 2. Classic ADV dialogue scene (02-dialogue.webp) — IC 1003 Setsuna in sunlit classroom.
    await page.goto(`${server.baseUrl}#scene=1003`, { waitUntil: "domcontentloaded" });
    await waitGameIdle(page);
    await advanceUntil(
      page,
      (needle) => {
        const g = window as unknown as { __wa2?: { reveal?: number; textLen?: number } };
        const text = document.querySelector(".dialogue")?.textContent ?? "";
        return text.includes(needle) && g.__wa2?.reveal === g.__wa2?.textLen;
      },
      "难道说，你听到了",
      120,
    );
    await waitGameIdle(page);
    await page.waitForTimeout(250);
    // Also save slot 0 here for Save/Load showcase!
    await page.evaluate(() => {
      const raw = localStorage.getItem("wa2.save.auto");
      if (raw) {
        const blob = JSON.parse(raw);
        blob.note = "IC · 黄昏的屋顶";
        localStorage.setItem("wa2.save.0", JSON.stringify(blob));
      }
    });
    await saveShot(page, "02-dialogue.webp");

    // 3. Branching choice overlay (03-choice.webp) — CC 2003 Chiaki 2-option choice with BG + sprite.
    await page.goto(`${server.baseUrl}#scene=2003`, { waitUntil: "domcontentloaded" });
    await waitGameIdle(page);
    await advanceUntil(
      page,
      () => Boolean(((window as unknown as { __wa2?: { choices?: number } }).__wa2?.choices ?? 0) >= 2),
      "",
      400,
    );
    await waitGameIdle(page);
    await page.waitForTimeout(250);
    await saveShot(page, "03-choice.webp");

    // 4. Full-page NVL Digital Novel mode (04-novel.webp) — 5000 Kazusa novel with rich multi-paragraph text.
    await page.goto(`${server.baseUrl}#scene=5000`, { waitUntil: "domcontentloaded" });
    await waitGameIdle(page);
    for (let i = 0; i < 4; i++) {
      await page.keyboard.press("Space");
      await page.waitForTimeout(80);
    }
    await waitGameIdle(page);
    await page.waitForTimeout(250);
    await page.evaluate(() => {
      const raw = localStorage.getItem("wa2.save.auto");
      if (raw) {
        const blob = JSON.parse(raw);
        blob.note = "特典小说 · 雪融化之时";
        localStorage.setItem("wa2.save.3", JSON.stringify(blob));
      }
    });
    await saveShot(page, "04-novel.webp");

    // Populate two more authentic save slots (1004, 3001) so Save/Load drawer looks rich & varied.
    await captureSaveFromScene(page, server.baseUrl, "1004", "我是小木曾雪菜", 1, "IC · 轻音乐同好会");
    await captureSaveFromScene(page, server.baseUrl, "3001", "初次见面", 2, "Coda · 斯特拉斯堡");

    // 5. CG Gallery screen (05-gallery.webp).
    await page.goto(server.baseUrl, { waitUntil: "networkidle" });
    await page.waitForSelector('.title-item[aria-label="回想"]', { timeout: 15_000 });
    await page.click('.title-item[aria-label="回想"]');
    await page.waitForSelector(".album-bar", { timeout: 15_000 });
    // Select IC chapter tab so the 16 seeded IC CGs populate the grid.
    const icBtn = page.locator('.album-group[aria-label="篇章"] button:has-text("IC")').first();
    if (await icBtn.count()) await icBtn.click();
    await page.waitForSelector(".album-grid img[src]", { timeout: 15_000 });
    await waitImagesLoaded(page, ".album-grid img[src]");
    await page.waitForTimeout(300);
    await saveShot(page, "05-gallery.webp");

    // Close gallery back to title.
    await page.keyboard.press("Escape");
    await page.waitForSelector(".title-bg", { timeout: 10_000 });

    // 6. Save / Load drawer (06-save-load.webp) showing populated save slots with scene thumbnails.
    await page.click('.title-item[aria-label="读档"]');
    await page.waitForSelector(".save-panel", { timeout: 10_000 });
    await page.waitForTimeout(400);
    await waitImagesLoaded(page, ".save-panel img");
    await page.waitForTimeout(250);
    await saveShot(page, "06-save-load.webp");

    // Close save panel back to title.
    await page.keyboard.press("Escape");
    await page.waitForSelector(".title-bg", { timeout: 10_000 });

    // 7. System Settings modal (07-settings.webp) with live reading preview & sliders.
    await page.click('.title-item[aria-label="设定"]');
    await page.waitForSelector(".settings-panel", { timeout: 10_000 });
    await page.waitForTimeout(350);
    await saveShot(page, "07-settings.webp");

    await context.close();
  } finally {
    await browser.close();
    await server.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
