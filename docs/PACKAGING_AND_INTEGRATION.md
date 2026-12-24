# Packaging & External Host Integration Guide

Reference specification for building compressed chunked bundles (`dist-pack/`) and integrating `white-album-2-web` into an external static web-game host (sub-path mount, external Service Worker, and cloud save sync).

---

## 1. Architecture & Build Outputs

### 1.1 CLI Overview

```bash
# Dry-run inventory, pruning, dedup, and cache hit estimate (no transcoding)
node tools/build_dist_pack.ts --dry-run

# Build default balanced bundle with bundled pack-sw.js
node tools/build_dist_pack.ts --profile tools/pack-profiles/gameroom-default.json

# Build for an external host Service Worker (sets WA2_EXTERNAL_SW=1, omits pack-sw.js)
node tools/build_dist_pack.ts --profile tools/pack-profiles/gameroom-default.json --external-sw

# Small representative bundle for fast E2E verification (~50 files + 1 HLS movie)
node tools/build_dist_pack.ts --sample
```

CLI options (`tools/build_dist_pack.ts`):
- `--profile <path>` — Profile JSON (default: `tools/pack-profiles/gameroom-default.json`)
- `--out <dir>` — Output directory (default: `dist-pack/<profile>[-sample]`)
- `--cache <dir>` — Content-addressed transcode cache (default: `.work/transcode-cache`)
- `--jobs <N>` — Parallel worker count (default: `cpus - 1`)
- `--dry-run` — Print asset inventory, pruning, dedup, and cache stats without encoding
- `--sample` — Build a small representative subset for E2E verification
- `--skip-app-build` — Skip `vp build` (reuse existing app shell in `--out`)
- `--external-sw` — Build app with `WA2_EXTERNAL_SW=1` (disables internal `pack-sw.js` registration) and omit `pack-sw.js` from output

### 1.2 Output Directory Layout (`dist-pack/<profile>/`)

All app assets use relative `./` URLs (`WA2_PACK_BUILD=1` sets Vite `base: "./"`), so the output directory can be mounted at `/` or any sub-path (for example `/games/wa2/`).

```text
dist-pack/<profile>/
├── index.html                        # App shell entry (relative ./ asset paths)
├── favicon.png                       # Loose root shell icon (available before SW claim)
├── app.webmanifest                   # Loose web manifest (available before SW claim)
├── pack-index.json                   # Chunk directory & file-to-chunk byte-range table
├── pack-sw.js                        # Bundled Service Worker (omitted with --external-sw)
├── build-report.json                 # Exact per-category, chunk, gzip & movie metrics
├── assets/
│   ├── index-<hash>.js               # Main Vue app bundle
│   ├── index-<hash>.css              # Main stylesheet (relative url(...) paths)
│   ├── hls-<hash>.js                 # Lazy hls.js chunk (loaded only when playing HLS)
│   ├── opus.worker-<hash>.js         # WASM Opus fallback worker (Safari / no native Opus)
│   ├── opus-ml-<hash>.js             # WASM Opus decoder module
│   ├── vorbis.worker-<hash>.js       # WASM Vorbis fallback worker
│   └── movies/
│       └── <stem>/                   # Lazy-streamed AV1 fMP4 HLS (never chunk-packed)
│           ├── index.m3u8            # Playlist with #EXT-X-INDEPENDENT-SEGMENTS
│           ├── init.mp4              # fMP4 initialization segment
│           └── seg_000.m4s ...       # 6s media segments
└── chunks/
    └── <sha256-16>.bin               # Immutable content-addressed binary pack chunks
```

No unpacked `assets/audio/`, `assets/bgs/`, `assets/sprites/`, `data/`, or `manual/` directories exist in `dist-pack/`.

### 1.3 Media vs. Volatile Chunk Isolation

`tools/pack/chunker.ts` packs assets into two strictly separated chunk groups that are never mixed in the same `chunks/<hash>.bin` file:

| Group | Categories | Behavior on Code / Script Updates |
| --- | --- | --- |
| `media` | `bgs`, `sprites`, `bgm`, `se`, `voice`, `fonts` | Content hashes remain identical when scripts, manifest, or app JS change (~550 MiB stays cached). |
| `volatile` | `data`, `manual`, `shell` | Small (~3–5 MiB post-gzip) chunk(s); only volatile chunk hashes change on text/script edits. |

Deduplication (`dedupByHash: true`) aliases identical files within the same chunk group to the same `[chunkIdx, offset, length, mimeIdx, enc?]` slice.

### 1.4 `pack-index.json` Schema

```ts
type PackEncoding = 0 | 1; // omitted or 0 = raw/identity, 1 = gzip (level 9)

type PackFileTuple =
  | [chunkIdx: number, offset: number, length: number, mimeIdx: number]
  | [chunkIdx: number, offset: number, length: number, mimeIdx: number, enc: 1];

interface PackIndex {
  version: 1;
  profile: string;
  chunkSizeMiB?: number;
  chunks: string[];                       // e.g. ["chunks/a1b2c3d4e5f60718.bin", ...]
  chunkSizes: number[];                   // Exact byte length of each chunk for truncation checks
  mimes: string[];                        // Deduplicated Content-Type table
  files: Record<string, PackFileTuple>;   // Canonical relative path -> tuple
}
```

#### Path Normalization & Request Serving Semantics
1. **Canonical path lookup**: Strip the mount scope prefix, query string (`?...`, e.g. `?wa2-retry=1`), and fragment (`#...`), then `decodeURIComponent(rel)` (required for non-ASCII paths such as `assets/bgs/root/雨640x360.png`). Reference implementation: `normalizePackPath` in `src/output/io/packReader.ts`.
2. **Raw entries (`enc` omitted or `0`)**:
   - Support `GET`, `HEAD`, and RFC 9110 single `Range: bytes=start-end` (`206 Partial Content` with `Content-Range`, `Accept-Ranges: bytes`, `416` on invalid range).
   - Set `Cache-Control: public, max-age=31536000, immutable`.
3. **Gzipped entries (`enc === 1`)**:
   - Applied automatically during packing to compressible text/structured formats (`.json`, `.txt`, `.html`, `.htm`, `.css`, `.js`, `.svg`, `.xml`, `.map`, `.webmanifest`) only when `gzipSync(buf, { level: 9 }).byteLength < buf.byteLength`. Never applied to pre-compressed media/binary formats.
   - **Critical Service Worker rule**: Per the Fetch Standard, browsers do **not** run HTTP content-decoding on synthetic Service Worker `new Response(...)` bodies. A Service Worker serving an `enc === 1` slice **must** pipe the chunk slice through `new DecompressionStream("gzip")` for non-`HEAD` requests and **omit** `Content-Encoding`, compressed `Content-Length`, and `Vary` — returning only `Content-Type: mime` and `Cache-Control: public, max-age=31536000, immutable`. Omitting those wire-encoding headers ensures Safari/WebKit, Chromium, HTML navigations (`manual/*.htm`), and Fetch Subresource Integrity (`fetch(url, { integrity })` against `data/manifest.json`) all handle the decoded stream cleanly without length mismatch or double-decode issues.
   - For `HEAD` in a Service Worker: return `200 OK` with `null` body, `Content-Type: mime`, and `Cache-Control` (no misleading compressed `Content-Length`).
   - For `Range` requests on `enc === 1`: never slice mid-gzip stream; ignore `Range` and return the full `200 OK` decoded response (RFC 9110 compliant).
   - *(Note: `sliceChunkRange` in `src/output/io/packReader.ts` is for raw HTTP wire responses from a Node/edge server, where the server sends raw gzipped bytes with `Content-Encoding: gzip` + `Content-Length` + `Vary: Accept-Encoding`.)*
4. **HLS movies (`assets/movies/**`)**: Never look up or cache in pack chunks; always pass straight through to HTTP network fetch.
   - **Offline / unreachable movie behavior**: Movies attempt load normally first (so cached or local playback still works). When a load fails while offline (`navigator.onLine === false`), `attachVideoSource` skips the extra HLS network retry and both gameplay movies (`StoryMovie`) and auto-opened startup playback (`StartupMovie` when `autoOpened === true`) auto-skip cleanly. Transient online failures retain retry/skip controls (`StoryMovie`) or an explicit error notice with return button (`StartupMovie`).

### 1.5 Mapping `pack-index.json` into an External Host SW Manifest

When integrating into a host that manages its own content-addressed Service Worker (for example a two-tier `startup` vs `all` precache manifest):

| Artifact Class | Source in `dist-pack/<profile>/` | Host Cache Tier | Notes |
| --- | --- | --- | --- |
| App shell | `index.html`, `favicon.png`, `app.webmanifest`, `assets/index-*.js`, `assets/index-*.css`, `assets/*.worker-*.js`, `assets/opus-ml-*.js`, `assets/hls-*.js`, `pack-index.json` | `startup` (eager) | Small shell needed before first paint. |
| Volatile chunk(s) | `chunks/<hash>.bin` where `build-report.json` `chunks[].group === "volatile"` | `startup` (eager) | Contains `data/manifest.json`, scenarios, scripts, manual (~3–5 MiB). |
| Media chunks | `chunks/<hash>.bin` where `build-report.json` `chunks[].group === "media"` | `all` (lazy or background precache) | Immutable 20 MiB chunks; fetch on demand + cache by content hash. |
| Lazy HLS movies | `assets/movies/<stem>/{index.m3u8,init.mp4,seg_*.m4s}` | `passthrough` (network-only / HTTP cache) | Never precache into SW CacheStorage; streamed on demand via `hls.js`. |

A host SW serving requests under `<mountPrefix>` only needs to:
1. Bypass `assets/movies/`, `chunks/`, and `pack-index.json`.
2. Look up `normalizePackPath(url.pathname, mountPrefix)` in `pack-index.json`.
3. Fetch/read the referenced `chunks/<hash>.bin` blob (deduplicating concurrent fetches in flight and validating `blob.size === chunkSizes[chunkIdx]`).
4. Slice `[offset, offset + length)` and apply the raw / `enc === 1` (`DecompressionStream("gzip")`) response rules above (reference: `tools/pack/sw-pack.js`).

---

## 2. Compression Config Reference & Tuning Guide

### 2.1 Profile JSON Schema (`tools/pack-profiles/*.json`)

| Field | Type | Description |
| --- | --- | --- |
| `name` | `string` | Profile identifier (used in default output path `dist-pack/<name>` and `pack-index.json`). |
| `chunkSizeMiB` | `number` | Target maximum size in MiB per pack chunk (`20` recommended for HTTP/2+3 & CDN limits). |
| `pruneUnused` | `boolean` | Prune assets in `public/` unreachable from scenarios, UI, gallery, manual, and manifest. |
| `dedupByHash` | `boolean` | Alias byte-identical encoded assets within each chunk group to one stored slice. |
| `audio.format` | `"opus"` | Output container/codec (`audio/ogg` Ogg Opus). Native decode with automatic WASM fallback. |
| `audio.voice` | `OpusEncodeConfig` | `{ bitrate, application, channels?, compressionLevel }` for `assets/audio/voice/**`. |
| `audio.bgm` | `OpusEncodeConfig` | `{ bitrate, application, channels?, compressionLevel }` for `assets/audio/bgm/**`. |
| `audio.se.short` | `SeTierConfig & { maxSec }` | Opus settings for SE clips with probed duration `<= maxSec` (default `30` s). |
| `audio.se.mid` | `SeTierConfig & { maxSec }` | Opus settings for SE clips with `short.maxSec < duration <= maxSec` (default `120` s). |
| `audio.se.long` | `SeTierConfig` | Opus settings for SE clips with `duration > mid.maxSec` (long ambience & concert stems). |
| `images.bgs` | `BgImageConfig` | `{ format: "avif", crf, preset, alphaFallback: { format: "webp", quality, effort } }`. Opaque even-dimension PNGs encode to AVIF (`libsvtav1`); alpha or tiny/strip PNGs fall back to WebP. |
| `images.sprites` | `WebpEncodeConfig` | `{ format: "webp", quality, effort }` for alpha character sprites (`assets/sprites/**`). |
| `movies` | `MovieEncodeConfig` | `{ mode: "hls-lazy", drop480p, codec: "av1", crf, preset, audioCodec: "aac" \| "libfdk_aac", audioBitrate, hlsTimeSec }`. When `drop480p: true`, 480p keys in `data/manifest.json` alias to their 720p HLS playlists. |

### 2.2 Preserved Profiles

| Profile | Target Core Size (excl. HLS) | Chunk Size | Voice | BGM | SE (`<30s / 30–120s / >120s`) | BGs (AVIF / alpha WebP) | Sprites (WebP) | Movies (AV1 HLS) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `gameroom-default.json` | ~545–560 MiB | 20 MiB | `14k audio` mono | `56k` | `48k / 32k / 40k` | `crf=26` / `q=75` | `q=75` | `crf=28`, `128k` AAC |
| `high-quality.json` | ~615–635 MiB | 20 MiB | `16k audio` mono | `64k` | `48k / 32k / 48k` | `crf=26` / `q=80` | `q=80` | `crf=26`, `128k` AAC |
| `compact-500m.json` | ~470–510 MiB | 10 MiB | `14k audio` mono | `48k` | `32k / 24k / 32k` | `crf=32` / `q=72` | `q=72` | `crf=34`, `96k` AAC |

### 2.3 Measured Quality & Size Trade-offs

| Asset Category | Parameter Notes | Measured Characteristics |
| --- | --- | --- |
| **Voice** (~45,777 mono clips, 1,595 MiB raw) | `12k` (`voip` or `audio`) vs `14k audio` vs `16k audio` | At `12k`, Opus drops into an ~8.3 kHz wideband bandwidth cliff with audible sibilance dulling. At **`14k audio`** and **`16k audio`**, Opus stays in super-wideband (~14.7 kHz) with clean vocal clarity. `14k` saves ~45–55 MiB over `16k` with negligible perceptual loss. |
| **BGM** (108 unique tracks, 263 MiB raw) | `48k` / `56k` / `64k` stereo `audio` | Piano/guitar-heavy soundtrack remains transparent at `56k–64k`; `48k` trades slight high-frequency sheen for smaller footprint. |
| **SE** (653 unique clips, 584 MiB raw) | Duration-tiered: `<=30s`, `30–120s`, `>120s` | Short UI/SFX transients need `48k`; mid-length environmental loops (`30–120s`) compress cleanly at `32k`; `>120s` clips include multi-channel live concert instrument stems (`40k–48k` preserves musical timbre). |
| **BGs** (981 unique PNGs, 730 MiB raw) | Opaque `AVIF crf=26, preset=6`; alpha/strip fallback `WebP q=75–80` | `inspectPng` + `canEncodeAvifSafely` guarantees zero alpha corruption on UI overlays/logos (`T0010.png`, `sys_*.png`) and tiny strips (`catch_H.png`). |
| **Sprites** (1,363 unique PNGs, 288 MiB raw) | `WebP q=75–80, effort=6` | Preserves crisp alpha edges and anime lineart at ~10–15% of raw PNG size. |
| **Text / Data** (`data/` + `manual/`, 19.2 MiB raw) | Lossless `gzipSync` level 9 inside volatile chunk | ~75–80% byte reduction (~4 MiB packed), zero fidelity loss, SRI-verified. |
| **Movies** (16 HD MP4s when `drop480p: true`, 870 MiB raw) | Lazy `AV1` (`libsvtav1`) `crf=26–28, preset=6` + `AAC 128k` fMP4 HLS (`6s` segments) | Streamed only when played; bypasses pack chunk cache completely. |

### 2.4 Incremental Rebuilds & `FFMPEG` Requirement

- **Transcode cache**: `.work/transcode-cache/` keys each artifact by `sha256(sourceBytes)` + canonical `EncodeSpec`. Changing `chunkSizeMiB` or tuning one category (e.g. `bgm.bitrate`) reuses 100% of cached artifacts from unaffected categories.
- **H.264 High Level 6.0 movies (`mv010`, `mv020`, `MV070`)**: Distro `ffmpeg-free` builds linked against `libopenh264` cannot decode High-profile level 6.0 H.264 streams. `tools/build_dist_pack.ts` runs a fast 1-frame decode preflight on uncached movies before batch encoding; if your system `ffmpeg` fails preflight, pass a full build with native H.264 + `libsvtav1` + `libopus` + `libwebp`:

```bash
FFMPEG=/path/to/ffmpeg node tools/build_dist_pack.ts --profile tools/pack-profiles/gameroom-default.json
```

---

## 3. Host Integration Playbook (SW + Cloud Saves)

### 3.1 Build Recipe for External Host SW

1. Build the bundle with `--external-sw`:
   ```bash
   node tools/build_dist_pack.ts \
     --profile tools/pack-profiles/gameroom-default.json \
     --external-sw \
     --out dist-pack/wa2-host
   ```
   This compiles the app with `WA2_PACK_BUILD=1` (relative `./` base) and `WA2_EXTERNAL_SW=1` (so `src/main.ts` skips `ensurePackServiceWorker()`), and omits `pack-sw.js` while emitting `pack-index.json`, `chunks/*.bin`, `assets/movies/**`, and `build-report.json`.
2. Mount `dist-pack/wa2-host/` at your desired sub-path (e.g. `/g/wa2/`).
3. Register your host Service Worker with scope covering `/g/wa2/`, reading `pack-index.json` per Section 1.4–1.5.
4. Inject your host bootstrap script into `index.html` (before the app module script `<script type="module" ...>`) to define `window.__WA2_BEFORE_BOOT__` and subscribe to `wa2:storage-change`.

### 3.2 `localStorage` Key Inventory

Typical total persisted size per player is **< 2 MiB** (hard profile schema cap: `8 MiB`).

#### Persistent Profile Keys (Exported/Imported by `window.__WA2_PROFILE__`)

| Key | Format | Description |
| --- | --- | --- |
| `wa2.settings` | JSON object | Volumes (`bgm`, `se`, `voice`, `voiceMix`), reading layout (`textSize`, `fontFamily`, `windowStyle`, `lineSpacing`, `dialogOpacity`), pacing (`textSpeed`, `autoDelay`, `timedDialogue`, `skipUnread`). |
| `wa2.input` | JSON object | Custom touch gestures, keyboard, and gamepad input preferences. |
| `wa2.startup` | `"0"` \| `"1"` | Startup movie auto-play preference. |
| `wa2.flags` | JSON `number[]` | Persistent route/ending completion flags across playthroughs. |
| `wa2.gallery.v1` | JSON `string[]` | Unlocked CG & scene gallery artwork IDs (`(ic\|root)\|assets/bgs/...`). |
| `wa2.journey.v1` | JSON `Decision[]` | Recorded choice history nodes for the route map / journey chart. |
| `wa2.read.<scene>` | Base64 bitset | Per-scene read-paragraph receipts (e.g. `wa2.read.1001`). |
| `wa2.save.auto` | JSON `SaveBlob` | Latest automatic stop save. |
| `wa2.save.quick` | JSON `SaveBlob` | Quick-save slot. |
| `wa2.save.0` .. `wa2.save.59` | JSON `SaveBlob` | 60 manual save slots (10 pages × 6 slots). |
| `wa2.deleted.v1` | JSON `DeletedSave[]` | Recently deleted manual saves trash bin (max 3 entries). |
| `wa2.checkpoints` | JSON `SaveBlob[]` | Rotating automatic backup checkpoints (max 8 entries). |

#### Transient / Device-Local Keys (Intentionally Excluded from Profile Sync)

| Key | Storage | Purpose |
| --- | --- | --- |
| `wa2.resume` | `sessionStorage` | Current tab reload/back-forward resume snapshot. |
| `wa2.pending-choice.v1` | `sessionStorage` | Pending choice replay during reload. |
| `wa2.preload.slowUntil` | `sessionStorage` | Transient slow-network preload backoff timestamp (`src/output/io/network.ts`). |
| `wa2.quick-scenery.v1` | `sessionStorage` | Ephemeral quick-load scenery preview bitmap (`src/output/video/quickScenery.ts`). |
| `wa2.restore.v1` | `localStorage` | Local one-step undo snapshot staged before profile import. |
| `wa2.profile-revision` | `localStorage` | Local cross-tab transaction revision token. |

### 3.3 Host Runtime Hooks & Cloud Sync Snippet

Three generic hooks connect the game to an external host without coupling `white-album-2-web` to any host API:

1. **`window.__WA2_BEFORE_BOOT__?: () => Promise<void> | void`**
   Awaited in `src/main.ts` **after** `window.__WA2_PROFILE__` is installed (and after bundled SW readiness when `pack-sw.js` is used) and **before** Vue mounts. Errors are caught and logged so offline boot never deadlocks.
2. **`window.addEventListener("wa2:storage-change", handler)`**
   Dispatched as `CustomEvent<{ kind: "manual" | "auto" | "settings" | "progress" | "import"; key: string | null; timestamp: number }>` only on actual persistent writes/deletes.
3. **`window.__WA2_PROFILE__`** (`{ exportAll(): string; importAll(raw: string): Promise<void>; keys(): string[] }`)
   Reuses the engine's canonical `wa2-web-profile` v1 serializer and strict atomic schema validator (`src/output/io/profile.ts`). Calling `importAll(raw)` validates every entry, commits atomically, clears stale pending-choice state, refreshes in-memory input/settings state, and dispatches `wa2:storage-change` (`kind: "import"`).

#### Example Host Bootstrap Script (injected before the app module)

```html
<script>
  (() => {
    const REMOTE_ENDPOINT = "/api/saves/wa2";
    let debounceTimer = null;
    let syncing = false;
    let dirty = false;
    let hydrating = false;

    async function pushSnapshot() {
      const bridge = window.__WA2_PROFILE__;
      if (!bridge) return;
      if (syncing) {
        dirty = true;
        return;
      }
      syncing = true;
      dirty = false;
      try {
        const snapshot = bridge.exportAll();
        await fetch(REMOTE_ENDPOINT, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: snapshot,
          keepalive: true,
        });
      } catch (err) {
        console.warn("Cloud save upload deferred:", err);
      } finally {
        syncing = false;
        if (dirty) void pushSnapshot();
      }
    }

    function schedulePush(immediate) {
      if (debounceTimer) clearTimeout(debounceTimer);
      if (immediate) {
        debounceTimer = null;
        void pushSnapshot();
      } else {
        debounceTimer = setTimeout(() => {
          debounceTimer = null;
          void pushSnapshot();
        }, 3000);
      }
    }

    // 1. Hydrate localStorage from cloud via atomic validated importAll() before Vue mounts.
    //    `hydrating` suppresses the echo upload triggered by importAll()'s "import" event.
    window.__WA2_BEFORE_BOOT__ = async () => {
      const res = await fetch(REMOTE_ENDPOINT, { cache: "no-store" });
      if (!res.ok) return;
      const raw = await res.text();
      if (!raw) return;
      hydrating = true;
      try {
        await window.__WA2_PROFILE__.importAll(raw);
      } finally {
        hydrating = false;
      }
    };

    // 2. React to game persistence events: immediate for explicit saves/settings/imports,
    //    debounced for high-frequency autosaves and read-progress bitsets.
    window.addEventListener("wa2:storage-change", (event) => {
      if (hydrating) return;
      const { kind } = event.detail || {};
      if (kind === "manual" || kind === "settings" || kind === "import") {
        schedulePush(true);
      } else if (kind === "auto" || kind === "progress") {
        schedulePush(false);
      }
    });

    // 3. Example: restore an older cloud snapshot live after boot using full atomic validation.
    window.restoreCloudSnapshot = async (snapshotJson) => {
      await window.__WA2_PROFILE__.importAll(snapshotJson);
      window.location.reload();
    };
  })();
</script>
```
