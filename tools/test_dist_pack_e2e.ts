import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import type { PackIndex } from "../src/output/io/packReader.ts";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_DIST = join(REPO_ROOT, "dist-pack/gameroom-default-sample");
const MOUNT_PREFIX = "/g/wa2/";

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

const MIME_BY_EXT: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".png": "image/png",
  ".bin": "application/octet-stream",
  ".m3u8": "application/vnd.apple.mpegurl",
  ".mp4": "video/mp4",
  ".m4s": "video/iso.segment",
};

function startSubpathServer(rootDir: string, mountPrefix = MOUNT_PREFIX) {
  const requests: string[] = [];
  const escapedRootRequests: string[] = [];
  const server = createServer(async (req, res) => {
    const urlPath = (req.url ?? "/").split("?", 1)[0];
    requests.push(urlPath);
    if (!urlPath.startsWith(mountPrefix)) {
      escapedRootRequests.push(urlPath);
      res.writeHead(404).end();
      return;
    }
    const subPath = urlPath.slice(mountPrefix.length);
    const rel = subPath === "" ? "index.html" : decodeURIComponent(subPath);
    const full = resolve(rootDir, rel);
    if (!full.startsWith(rootDir)) {
      res.writeHead(403).end();
      return;
    }
    try {
      const st = await stat(full);
      if (!st.isFile()) {
        res.writeHead(404).end();
        return;
      }
      const data = await readFile(full);
      const mime = MIME_BY_EXT[extname(full).toLowerCase()] ?? "application/octet-stream";
      res.writeHead(200, {
        "Content-Type": mime,
        "Content-Length": String(data.byteLength),
        "Cache-Control": "no-cache",
      });
      if (req.method === "HEAD") res.end();
      else res.end(data);
    } catch {
      res.writeHead(404).end();
    }
  });

  return new Promise<{
    baseUrl: string;
    requests: string[];
    escapedRootRequests: string[];
    close: () => Promise<void>;
  }>((resolveServer) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") throw new Error("Unexpected server address");
      resolveServer({
        baseUrl: `http://127.0.0.1:${addr.port}${mountPrefix}`,
        requests,
        escapedRootRequests,
        close: () => new Promise<void>((r) => server.close(() => r())),
      });
    });
  });
}

async function main() {
  const distDir = process.argv[2] ? resolve(process.argv[2]) : DEFAULT_DIST;
  assert(existsSync(join(distDir, "pack-index.json")), `Missing pack-index.json in ${distDir}`);
  assert(existsSync(join(distDir, "pack-sw.js")), `Missing pack-sw.js in ${distDir}`);

  // Confirm pack-sw.js embeds the pack-index hash header so SW updates trigger pruneStale().
  const swText = readFileSync(join(distDir, "pack-sw.js"), "utf8");
  assert(/^\/\/ pack-index: [0-9a-f]{16}\n/.test(swText), "pack-sw.js must embed pack-index hash banner");

  // Confirm HLS playlist includes #EXT-X-INDEPENDENT-SEGMENTS.
  const m3u8Text = readFileSync(join(distDir, "assets/movies/mv000/index.m3u8"), "utf8");
  assert(m3u8Text.includes("#EXT-X-INDEPENDENT-SEGMENTS"), "HLS playlist must declare independent segments");

  // Confirm zero unpacked tiny files exist in dist-pack.
  for (const forbiddenDir of ["assets/audio", "assets/bgs", "assets/sprites", "data", "manual"]) {
    assert(!existsSync(join(distDir, forbiddenDir)), `Unpacked directory should not exist: ${forbiddenDir}`);
  }

  // Confirm build-report.json records lossless gzip savings on data/ + manual/.
  const report = JSON.parse(readFileSync(join(distDir, "build-report.json"), "utf8")) as {
    totals: {
      volatileRawBytes: number;
      volatilePackedBytes: number;
      gzipEntries: number;
      gzipRawBytes: number;
      gzipPackedBytes: number;
      gzipSavedBytes: number;
    };
    categories: Record<
      string,
      { rawBytes: number; packedBytes: number; gzipEntries: number; gzipRawBytes: number; gzipPackedBytes: number }
    >;
  };
  assert(report.totals.gzipEntries > 0, "build-report.json must record gzipped entries");
  assert(report.totals.gzipSavedBytes > 0, "build-report.json must record positive gzip byte savings");
  assert(
    report.totals.volatilePackedBytes < report.totals.volatileRawBytes,
    "volatile chunk bytes must be smaller than raw bytes after gzip",
  );
  assert(report.categories.data.gzipEntries > 0, "data/ category must have gzipped entries");
  assert(
    report.categories.data.gzipPackedBytes < report.categories.data.gzipRawBytes,
    "data/ category must show gzip byte savings",
  );
  assert(report.categories.manual.gzipEntries > 0, "manual/ category must have gzipped entries");
  assert(
    report.categories.manual.gzipPackedBytes < report.categories.manual.gzipRawBytes,
    "manual/ category must show gzip byte savings",
  );

  const packIndex = JSON.parse(readFileSync(join(distDir, "pack-index.json"), "utf8")) as PackIndex;
  assert.equal(packIndex.files["data/scenario/1001.json"]?.[4], 1, "1001.json must be stored gzipped");
  assert.equal(packIndex.files["data/scripts/root/1001.txt"]?.[4], 1, "1001.txt must be stored gzipped");
  assert.equal(packIndex.files["manual/index.htm"]?.[4], 1, "manual/index.htm must be stored gzipped");
  const expectedScenarioGzipLen = packIndex.files["data/scenario/1001.json"]![2];
  const expectedScriptGzipLen = packIndex.files["data/scripts/root/1001.txt"]![2];
  const pickFile = (prefix: string, mime?: string) => {
    for (const [rel, tuple] of Object.entries(packIndex.files)) {
      if (!rel.startsWith(prefix)) continue;
      if (mime && packIndex.mimes[tuple[3]] !== mime) continue;
      return rel;
    }
    throw new Error(`No sample file matching ${prefix} (${mime ?? "any"})`);
  };

  const sampleAvifBg = pickFile("assets/bgs/", "image/avif");
  const sampleAlphaBg = "assets/bgs/root/T0010.png";
  const sampleSprite = pickFile("assets/sprites/", "image/webp");
  const sampleVoice = pickFile("assets/audio/voice/", "audio/ogg");
  const sampleBgm = pickFile("assets/audio/bgm/", "audio/ogg");
  const sampleSe = pickFile("assets/audio/se/", "audio/ogg");

  const server = await startSubpathServer(distDir, MOUNT_PREFIX);
  const browser = await chromium.launch({
    executablePath: findChromiumExecutable(),
    args: ["--mute-audio", "--autoplay-policy=no-user-gesture-required"],
  });

  try {
    for (const prefix of ["/", MOUNT_PREFIX]) {
      const host = await startSubpathServer(distDir, prefix);
      const boot = await browser.newPage();
      try {
        const retries = new Set<string>();
        await boot.route("**/assets/index-*", route => {
          const url = new URL(route.request().url());
          if (!url.search) return route.abort();
          assert.equal(url.searchParams.get("wa2-entry"), "1");
          retries.add(extname(url.pathname));
          return route.continue();
        });
        await boot.addInitScript(() => {
          if (sessionStorage.tried) return;
          sessionStorage.tried = "1";
          navigator.serviceWorker.register = async () => { throw new Error("Registration failed"); };
        });
        await boot.goto(host.baseUrl);
        const alert = boot.getByRole("alert").filter({ hasText: "资源包初始化失败" });
        await alert.waitFor({ timeout: 5000 });
        assert.deepEqual(retries, new Set([".css", ".js"]));
        assert(!host.requests.includes(prefix + "data/manifest.json"));
        await boot.unroute("**/assets/index-*");
        await alert.getByRole("button", { name: "重试" }).click();
        await boot.waitForSelector(".title-bg", { timeout: 10000 });
        console.log("Entry JS/CSS retry and pack initialization recovery passed", prefix);
      } finally {
        await boot.close();
        await host.close();
      }
    }

    // 1. Sub-path (/g/wa2/) Title screen + CSS url(...) + SW chunk serving + AVIF/WebP + AV1 fMP4 HLS.
    const context = await browser.newContext({ reducedMotion: "reduce" });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));

    await page.goto(server.baseUrl, { waitUntil: "networkidle" });
    await page.waitForSelector(".title-bg", { timeout: 15_000 });
    await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller), { timeout: 10_000 });

    const swAndImages = await page.evaluate(
      async ({ sampleAvifBg, sampleAlphaBg, sampleSprite, sampleVoice, sampleBgm, sampleSe }) => {
        const reg = await navigator.serviceWorker.getRegistration();
        const swScope = reg ? new URL(reg.scope).pathname : "";
        const cache = await caches.open("wa2-pack-chunks-v1");
        const cachedUrls = (await cache.keys()).map((k) => new URL(k.url).pathname);

        // Verify CSS url(...) backgrounds on pseudo-elements resolved under /g/wa2/!
        const titleItem = document.querySelector(".title-item");
        const titleItemBg = titleItem ? getComputedStyle(titleItem, "::before").backgroundImage : "";
        const menuEl = document.querySelector(".title-wrap .menu");
        const menuAfterBg = menuEl ? getComputedStyle(menuEl, "::after").backgroundImage : "";

        const checkFetch = async (path: string) => {
          const res = await fetch(path);
          const buf = await res.arrayBuffer();
          return {
            ok: res.ok,
            status: res.status,
            mime: res.headers.get("Content-Type"),
            size: buf.byteLength,
            headHex: Array.from(new Uint8Array(buf.slice(0, 40)))
              .map((b) => b.toString(16).padStart(2, "0"))
              .join(""),
          };
        };

        const rangeRes = await fetch(sampleVoice, { headers: { Range: "bytes=0-63" } });
        const rangeBuf = await rangeRes.arrayBuffer();

        // Verify gzipped scenario/script files: Content-Encoding: gzip, clean decode,
        // Fetch SRI integrity pass, HEAD headers, and Range -> 200 OK full gzip response.
        const manifestRes = await fetch("data/manifest.json");
        const manifestJson = (await manifestRes.json()) as { integrity?: Record<string, string> };
        const scenarioSri = manifestJson.integrity?.["scenario/1001.json"];
        const scriptSri = manifestJson.integrity?.["scripts/root/1001.txt"];

        const checkGzipSri = async (path: string, integrity: string | undefined, parseJson = false) => {
          const res = await fetch(path, { integrity });
          const text = await res.text();
          if (parseJson) JSON.parse(text);
          const headRes = await fetch(path, { method: "HEAD" });
          const gzipRangeRes = await fetch(path, { headers: { Range: "bytes=0-31" } });
          const gzipRangeText = await gzipRangeRes.text();
          return {
            ok: res.ok,
            status: res.status,
            contentEncoding: res.headers.get("Content-Encoding"),
            contentType: res.headers.get("Content-Type"),
            contentLength: res.headers.get("Content-Length"),
            vary: res.headers.get("Vary"),
            decodedBytes: new TextEncoder().encode(text).byteLength,
            decodedLen: text.length,
            prefix: text.slice(0, 64),
            headStatus: headRes.status,
            headEncoding: headRes.headers.get("Content-Encoding"),
            headLength: headRes.headers.get("Content-Length"),
            rangeStatus: gzipRangeRes.status,
            rangeEncoding: gzipRangeRes.headers.get("Content-Encoding"),
            rangeMatchesFull: gzipRangeText === text,
          };
        };

        const scenarioGzipCheck = await checkGzipSri("data/scenario/1001.json", scenarioSri, true);
        const scriptGzipCheck = await checkGzipSri("data/scripts/root/1001.txt", scriptSri, false);

        const decodeImg = (src: string) =>
          new Promise<{ width: number; height: number; hasTransparent: boolean; hasOpaque: boolean }>(
            (resolve, reject) => {
              const img = new Image();
              img.onload = () => {
                const c = document.createElement("canvas");
                c.width = img.naturalWidth;
                c.height = img.naturalHeight;
                const ctx = c.getContext("2d")!;
                ctx.drawImage(img, 0, 0);
                const data = ctx.getImageData(0, 0, c.width, c.height).data;
                let hasTransparent = false;
                let hasOpaque = false;
                for (let i = 3; i < data.length; i += 4) {
                  if (data[i] === 0) hasTransparent = true;
                  if (data[i] === 255) hasOpaque = true;
                  if (hasTransparent && hasOpaque) break;
                }
                resolve({ width: img.naturalWidth, height: img.naturalHeight, hasTransparent, hasOpaque });
              };
              img.onerror = () => reject(new Error(`Image failed: ${src}`));
              img.src = src;
            },
          );

        return {
          swScope,
          cachedUrls,
          titleItemBg,
          menuAfterBg,
          avifFetch: await checkFetch(sampleAvifBg),
          alphaBgFetch: await checkFetch(sampleAlphaBg),
          spriteFetch: await checkFetch(sampleSprite),
          voiceFetch: await checkFetch(`${sampleVoice}?wa2-retry=1`),
          bgmFetch: await checkFetch(sampleBgm),
          seFetch: await checkFetch(sampleSe),
          rangeCheck: {
            status: rangeRes.status,
            size: rangeBuf.byteLength,
            contentRange: rangeRes.headers.get("Content-Range"),
          },
          scenarioGzipCheck,
          scriptGzipCheck,
          scenarioSriPresent: Boolean(scenarioSri),
          scriptSriPresent: Boolean(scriptSri),
          avifImg: await decodeImg(sampleAvifBg),
          alphaBgImg: await decodeImg(sampleAlphaBg),
          spriteImg: await decodeImg(sampleSprite),
        };
      },
      { sampleAvifBg, sampleAlphaBg, sampleSprite, sampleVoice, sampleBgm, sampleSe },
    );

    assert.equal(swAndImages.swScope, MOUNT_PREFIX, "SW scope must match sub-path mount");
    assert(
      swAndImages.cachedUrls.some((u) => u.startsWith(`${MOUNT_PREFIX}chunks/`)),
      "SW must cache chunks under sub-path",
    );
    assert(
      swAndImages.titleItemBg.includes(`${MOUNT_PREFIX}assets/bgs/root/T0101.png`),
      `CSS url() on .title-item::before must resolve under ${MOUNT_PREFIX}, got: ${swAndImages.titleItemBg}`,
    );
    assert(
      swAndImages.menuAfterBg.includes(`${MOUNT_PREFIX}assets/bgs/root/T0201.png`),
      `CSS url() on .menu::after must resolve under ${MOUNT_PREFIX}, got: ${swAndImages.menuAfterBg}`,
    );
    assert.equal(swAndImages.avifFetch.mime, "image/avif");
    assert.equal(swAndImages.alphaBgFetch.mime, "image/webp");
    assert.equal(swAndImages.spriteFetch.mime, "image/webp");
    assert.equal(swAndImages.voiceFetch.mime, "audio/ogg");
    assert.equal(swAndImages.bgmFetch.mime, "audio/ogg");
    assert.equal(swAndImages.seFetch.mime, "audio/ogg");
    // "OpusHead" in hex = 4f70757348656164
    assert(swAndImages.voiceFetch.headHex.includes("4f70757348656164"), "Voice must be Ogg Opus");
    assert(swAndImages.bgmFetch.headHex.includes("4f70757348656164"), "BGM must be Ogg Opus");
    assert(swAndImages.seFetch.headHex.includes("4f70757348656164"), "SE must be Ogg Opus");

    assert.equal(swAndImages.rangeCheck.status, 206);
    assert.equal(swAndImages.rangeCheck.size, 64);
    assert(swAndImages.rangeCheck.contentRange?.startsWith("bytes 0-63/"));

    assert(swAndImages.scenarioSriPresent, "manifest.integrity must include scenario/1001.json");
    assert(swAndImages.scriptSriPresent, "manifest.integrity must include scripts/root/1001.txt");
    for (const [label, check, expectedLen] of [
      ["data/scenario/1001.json", swAndImages.scenarioGzipCheck, expectedScenarioGzipLen],
      ["data/scripts/root/1001.txt", swAndImages.scriptGzipCheck, expectedScriptGzipLen],
    ] as const) {
      assert.equal(check.status, 200, `${label} status`);
      assert.equal(check.contentEncoding, null, `${label} decompressed SW stream must omit Content-Encoding`);
      assert.equal(check.contentLength, null, `${label} decompressed SW stream must omit compressed Content-Length`);
      assert.equal(check.vary, null, `${label} decompressed SW stream must omit Vary`);
      assert(check.decodedBytes > expectedLen, `${label} decoded bytes must exceed gzip length`);
      assert.equal(check.headStatus, 200, `${label} HEAD status`);
      assert.equal(check.headEncoding, null, `${label} HEAD must omit Content-Encoding`);
      assert.equal(check.headLength, null, `${label} HEAD must omit compressed Content-Length`);
      assert.equal(check.rangeStatus, 200, `${label} Range must return full 200 OK`);
      assert.equal(check.rangeEncoding, null, `${label} Range must omit Content-Encoding`);
      assert.equal(check.rangeMatchesFull, true, `${label} Range body must equal full decoded text`);
    }
    const rawScenarioBytes = readFileSync(join(REPO_ROOT, "public/data/scenario/1001.json")).byteLength;
    const rawScriptBytes = readFileSync(join(REPO_ROOT, "public/data/scripts/root/1001.txt")).byteLength;
    assert.equal(swAndImages.scenarioGzipCheck.decodedBytes, rawScenarioBytes, "Decoded 1001.json byte count");
    assert.equal(swAndImages.scriptGzipCheck.decodedBytes, rawScriptBytes, "Decoded 1001.txt byte count");

    assert(swAndImages.avifImg.width > 0 && swAndImages.avifImg.height > 0, "AVIF BG decoded");
    assert(
      swAndImages.alphaBgImg.width > 0 &&
        swAndImages.alphaBgImg.hasTransparent &&
        swAndImages.alphaBgImg.hasOpaque,
      "Alpha UI BG WebP preserves transparency",
    );
    assert(
      swAndImages.spriteImg.width > 0 &&
        swAndImages.spriteImg.hasTransparent &&
        swAndImages.spriteImg.hasOpaque,
      "Alpha sprite WebP preserves transparency",
    );

    // Click startup movie trigger -> plays AV1 fMP4 HLS mv000/index.m3u8 via lazy hls.js under /g/wa2/!
    await page.click(".startup-link");
    await page.waitForSelector(".startup video", { timeout: 10_000 });
    await page.waitForFunction(
      () => {
        const v = document.querySelector<HTMLVideoElement>(".startup video");
        return Boolean(v && v.videoWidth > 0 && v.currentTime > 0.15);
      },
      { timeout: 15_000 },
    );
    const hlsStats = await page.evaluate(async () => {
      const v = document.querySelector<HTMLVideoElement>(".startup video")!;
      const cache = await caches.open("wa2-pack-chunks-v1");
      const cachedUrls = (await cache.keys()).map((k) => new URL(k.url).pathname);
      return {
        videoWidth: v.videoWidth,
        videoHeight: v.videoHeight,
        currentTime: v.currentTime,
        movieCachedInPack: cachedUrls.some((u) => u.includes("/movies/")),
      };
    });
    assert(hlsStats.videoWidth > 0 && hlsStats.videoHeight > 0);
    assert(hlsStats.currentTime > 0.15);
    assert.equal(hlsStats.movieCachedInPack, false, "Lazy HLS movies must bypass pack chunk cache");
    assert(server.requests.includes(`${MOUNT_PREFIX}assets/movies/mv000/index.m3u8`), "Requested HLS playlist");
    assert(server.requests.includes(`${MOUNT_PREFIX}assets/movies/mv000/init.mp4`), "Requested fMP4 init segment");
    assert(server.requests.some((r) => r.startsWith(MOUNT_PREFIX) && r.endsWith(".m4s")), "Requested fMP4 segment");
    assert.deepEqual(server.escapedRootRequests, [], "No request may escape /g/wa2/ sub-path");
    assert.deepEqual(errors, []);

    // Close startup movie overlay back to Title screen, then verify offline movie auto-skip!
    await page.keyboard.press("Escape");
    await page.waitForSelector(".startup", { state: "detached", timeout: 5_000 });

    // 1b. Offline movie auto-skip: go offline with chunks cached and start New Game (1001),
    // which immediately encounters opening movie mv010 at 1001/4. StoryMovie must auto-skip
    // cleanly within < 1.5s and reach the first dialogue line without stalling on an error modal.
    await context.setOffline(true);
    const offlineStart = Date.now();
    await page.click('.title-item[aria-label="开始游戏"]');
    await page.waitForFunction(
      () => {
        const g = window as unknown as { __wa2?: { scene?: string; line?: string | null; movie?: unknown } };
        return g.__wa2?.scene === "1001" && Boolean(g.__wa2?.line) && !g.__wa2?.movie;
      },
      { timeout: 3_000 },
    );
    const offlineSkipMs = Date.now() - offlineStart;
    const offlineErrorModal = await page.locator(".movie-actions").count();
    await context.setOffline(false);
    assert(offlineSkipMs < 1500, `Offline movie auto-skip took ${offlineSkipMs}ms (expected < 1500ms)`);
    assert.equal(offlineErrorModal, 0, "Offline movie auto-skip must not show a blocking error modal");

    // 2. Opus audio decode via real AudioManager (native AND forced opus.worker WASM fallback).
    const runAudioCheck = async (forceWasmFallback: boolean) => {
      const audioPage = await context.newPage();
      const pageErrors: string[] = [];
      audioPage.on("pageerror", (err) => pageErrors.push(err.message));

      await audioPage.addInitScript((forceFallback) => {
        const g = window as unknown as {
          __opusProbe: { nativeTries: number; opusWorkers: number; starts: Array<{ duration: number; rms: number }> };
        };
        g.__opusProbe = { nativeTries: 0, opusWorkers: 0, starts: [] };

        const NativeWorker = window.Worker;
        window.Worker = new Proxy(NativeWorker, {
          construct(target, args) {
            if (String(args[0]).includes("opus.worker")) g.__opusProbe.opusWorkers++;
            return Reflect.construct(target, args);
          },
        });

        const origDecode = AudioContext.prototype.decodeAudioData;
        AudioContext.prototype.decodeAudioData = function (raw: ArrayBuffer, ...rest) {
          g.__opusProbe.nativeTries++;
          if (forceFallback) {
            structuredClone(raw, { transfer: [raw] });
            return Promise.reject(new DOMException("Simulated Safari no-Opus", "EncodingError"));
          }
          return origDecode.call(this, raw, ...rest);
        };

        const origStart = AudioBufferSourceNode.prototype.start;
        AudioBufferSourceNode.prototype.start = function (...args) {
          if (this.buffer) {
            const samples = this.buffer.getChannelData(0);
            let energy = 0;
            for (let i = 0; i < samples.length; i++) energy += samples[i] * samples[i];
            g.__opusProbe.starts.push({
              duration: this.buffer.duration,
              rms: Math.sqrt(energy / samples.length),
            });
          }
          return origStart.apply(this, args);
        };
      }, forceWasmFallback);

      await audioPage.goto(`${server.baseUrl}#scene=5000`, { waitUntil: "domcontentloaded" });
      await audioPage.waitForFunction(
        () => {
          const g = window as unknown as { __wa2?: { line?: unknown }; __wa2Audio?: unknown };
          return Boolean(g.__wa2?.line && g.__wa2Audio);
        },
        { timeout: 15_000 },
      );

      const stats = await audioPage.evaluate(
        async ({ sampleVoice, sampleBgm, sampleSe }) => {
          const g = window as unknown as {
            __wa2Audio: {
              stopAll: () => void;
              playVoice: (u: string) => Promise<unknown>;
              playBgm: (u: string) => Promise<unknown>;
              playSe: (u: string) => Promise<unknown>;
            };
            __opusProbe: {
              nativeTries: number;
              opusWorkers: number;
              starts: Array<{ duration: number; rms: number }>;
            };
          };
          g.__wa2Audio.stopAll();
          g.__opusProbe.nativeTries = 0;
          g.__opusProbe.opusWorkers = 0;
          g.__opusProbe.starts = [];
          await g.__wa2Audio.playVoice(sampleVoice);
          await g.__wa2Audio.playSe(sampleSe);
          await g.__wa2Audio.playBgm(sampleBgm);
          return g.__opusProbe;
        },
        { sampleVoice, sampleBgm, sampleSe },
      );

      assert.deepEqual(pageErrors, []);
      await audioPage.close();
      return stats;
    };

    const nativeAudio = await runAudioCheck(false);
    const wasmAudio = await runAudioCheck(true);

    assert.equal(nativeAudio.starts.length, 3, "Native Opus decoded voice, SE, and BGM");
    assert.equal(nativeAudio.opusWorkers, 0, "Native Opus uses zero workers");
    assert.equal(wasmAudio.starts.length, 3, "WASM opus.worker decoded voice, SE, and BGM");
    assert.equal(wasmAudio.opusWorkers, 3, "WASM fallback spawned opus.worker for all 3 Opus clips");
    assert.equal(wasmAudio.nativeTries, 1, "After first Opus failure, nativeOpus=false skips native on clips 2 & 3");
    assert.deepEqual(server.escapedRootRequests, [], "No audio/worker request may escape /g/wa2/ sub-path");

    for (let i = 0; i < 3; i++) {
      assert(nativeAudio.starts[i].rms > 0 && wasmAudio.starts[i].rms > 0);
      assert(
        Math.abs(nativeAudio.starts[i].duration - wasmAudio.starts[i].duration) < 0.06,
        `Duration mismatch on clip ${i}: native=${nativeAudio.starts[i].duration}, wasm=${wasmAudio.starts[i].duration}`,
      );
    }

    console.log("Dist-pack E2E Chromium (/g/wa2/ sub-path) verification PASSED:", {
      mountPrefix: MOUNT_PREFIX,
      escapedRootRequests: server.escapedRootRequests.length,
      chunksCached: swAndImages.cachedUrls.filter((u) => u.startsWith(`${MOUNT_PREFIX}chunks/`)).length,
      gzipEntries: report.totals.gzipEntries,
      gzipSavedBytes: report.totals.gzipSavedBytes,
      avifBg: `${swAndImages.avifImg.width}x${swAndImages.avifImg.height}`,
      alphaBgWebp: `${swAndImages.alphaBgImg.width}x${swAndImages.alphaBgImg.height} (alpha ok)`,
      alphaSpriteWebp: `${swAndImages.spriteImg.width}x${swAndImages.spriteImg.height} (alpha ok)`,
      hlsAv1: `${hlsStats.videoWidth}x${hlsStats.videoHeight} @ ${hlsStats.currentTime.toFixed(2)}s`,
      offlineMovieAutoSkipMs: offlineSkipMs,
      opusNativeStarts: nativeAudio.starts.length,
      opusWasmStarts: wasmAudio.starts.length,
      opusWasmWorkers: wasmAudio.opusWorkers,
    });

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
