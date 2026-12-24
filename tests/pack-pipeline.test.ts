import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { deflateSync, gunzipSync } from "node:zlib";
import { describe, expect, test } from "vite-plus/test";
import {
  lookupPackEntry,
  normalizePackPath,
  parsePackIndex,
  sliceChunkRange,
} from "../src/output/io/packReader";
import { isCompressibleAsset, packIntoChunks, type PackInputItem } from "../tools/pack/chunker";
import { canEncodeAvifSafely, inspectPng, probeAudioDuration } from "../tools/pack/mediaProbe";
import { collectReachableAssets } from "../tools/pack/reachability";
import { computeEncodeKey, selectSeEncodeSpec, sha256Buffer } from "../tools/pack/transcode";
import type { PackProfile } from "../tools/pack/types";
import { manifest } from "./helpers/headlessHarness";

const crc32Table = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  let crc = 0xffffffff;
  for (let i = 4; i < 8 + data.length; i++) crc = crc32Table[(crc ^ out[i]) & 0xff] ^ (crc >>> 8);
  view.setUint32(8 + data.length, (crc ^ 0xffffffff) >>> 0);
  return out;
}

function makeSyntheticRgbaPng(width: number, height: number, alphaByte: number): Uint8Array {
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = new Uint8Array(13);
  const view = new DataView(ihdr.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  ihdr[8] = 8; // depth
  ihdr[9] = 6; // RGBA
  const rowSize = 1 + width * 4;
  const raw = new Uint8Array(rowSize * height);
  for (let y = 0; y < height; y++) {
    raw[y * rowSize] = 0; // filter None
    for (let x = 0; x < width; x++) {
      const p = y * rowSize + 1 + x * 4;
      raw[p] = 100;
      raw[p + 1] = 150;
      raw[p + 2] = 200;
      raw[p + 3] = x === 0 && y === 0 ? alphaByte : 255;
    }
  }
  const idat = deflateSync(raw);
  return Buffer.concat([
    sig,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", new Uint8Array(0)),
  ]);
}

describe("PNG alpha & audio duration probes", () => {
  test("routes opaque RGBA/RGB PNGs to AVIF and alpha or tiny/odd PNGs to WebP fallback", () => {
    const opaqueRgba = makeSyntheticRgbaPng(64, 64, 255);
    const opaqueInfo = inspectPng(opaqueRgba);
    expect(opaqueInfo).toMatchObject({ width: 64, height: 64, colorType: 6, hasAlpha: false });
    expect(canEncodeAvifSafely(opaqueInfo)).toBe(true);

    const transparentRgba = makeSyntheticRgbaPng(64, 64, 128);
    const alphaInfo = inspectPng(transparentRgba);
    expect(alphaInfo).toMatchObject({ width: 64, height: 64, colorType: 6, hasAlpha: true });
    expect(canEncodeAvifSafely(alphaInfo)).toBe(false);

    // Real WA2 assets: opaque BG -> AVIF, alpha title logo -> WebP, 1280x1 catch_H -> WebP.
    const realBg = inspectPng(readFileSync("public/assets/bgs/ic_bak/b100101.png"));
    expect(realBg.hasAlpha).toBe(false);
    expect(canEncodeAvifSafely(realBg)).toBe(true);

    const realLogo = inspectPng(readFileSync("public/assets/bgs/root/T0010.png"));
    expect(realLogo.hasAlpha).toBe(true);
    expect(canEncodeAvifSafely(realLogo)).toBe(false);

    const realStrip = inspectPng(readFileSync("public/assets/bgs/root/catch_H.png"));
    expect(canEncodeAvifSafely(realStrip)).toBe(false);
  });

  test("probes durations for real RIFF and Ogg Vorbis audio files", () => {
    const riffDur = probeAudioDuration(readFileSync("public/assets/audio/se/root/se00001.ogg"));
    expect(riffDur).not.toBeNull();
    expect(riffDur!).toBeGreaterThan(0);

    const oggDur = probeAudioDuration(readFileSync("public/assets/audio/voice/root/v00727.ogg"));
    expect(oggDur).not.toBeNull();
    expect(oggDur!).toBeGreaterThan(0.5);
  });
});

describe("chunker, compact pack-index, dedup, slicing & cache isolation", () => {
  test("deduplicates identical blobs, isolates media vs volatile chunks, and slices ranges cleanly", () => {
    const sharedBytes = new Uint8Array([10, 20, 30, 40, 50, 60, 70, 80, 90, 100]);
    const uniqueMedia = new Uint8Array(64).fill(7);
    const volatileA = Buffer.from('{"v":1}', "utf8");
    const volatileB = Buffer.from('{"v":2}', "utf8");

    const buildPack = (metaBytes: Uint8Array) => {
      const items: PackInputItem[] = [
        {
          relPath: "assets/audio/bgm/ic/bgm00000.ogg",
          category: "bgm",
          chunkGroup: "media",
          dedupKey: sha256Buffer(sharedBytes),
          mime: "audio/ogg",
          bytes: sharedBytes,
        },
        {
          relPath: "assets/audio/bgm/root/bgm00000.ogg",
          category: "bgm",
          chunkGroup: "media",
          dedupKey: sha256Buffer(sharedBytes),
          mime: "audio/ogg",
          bytes: sharedBytes,
        },
        {
          relPath: "assets/bgs/root/雨640x360.png",
          category: "bgs",
          chunkGroup: "media",
          dedupKey: sha256Buffer(uniqueMedia),
          mime: "image/webp",
          bytes: uniqueMedia,
        },
        {
          relPath: "data/manifest.json",
          category: "data",
          chunkGroup: "volatile",
          dedupKey: sha256Buffer(metaBytes),
          mime: "application/json; charset=utf-8",
          bytes: metaBytes,
        },
      ];
      return packIntoChunks(items, {
        profile: "test",
        chunkSizeBytes: 1024 * 1024,
        dedupByHash: true,
      });
    };

    const pack1 = buildPack(volatileA);
    const pack2 = buildPack(volatileB);

    // Media and volatile chunks are strictly separated; updating data/ preserves media chunk hash!
    expect(pack1.chunks).toHaveLength(2);
    expect(pack1.chunks[0].group).toBe("media");
    expect(pack1.chunks[1].group).toBe("volatile");
    expect(pack1.chunks[0].file).toBe(pack2.chunks[0].file);
    expect(pack1.chunks[1].file).not.toBe(pack2.chunks[1].file);

    // Compact JSON round-trip & dedup aliasing.
    const parsed = parsePackIndex(JSON.parse(JSON.stringify(pack1.index)));
    expect(pack1.dedupAliases).toBe(1);
    const e1 = lookupPackEntry(parsed, "assets/audio/bgm/ic/bgm00000.ogg");
    const e2 = lookupPackEntry(parsed, "assets/audio/bgm/root/bgm00000.ogg");
    expect(e1).not.toBeNull();
    expect(e2).toEqual(e1);

    // Non-ASCII percent-encoded, relative ./, query string, and sub-path lookups work.
    const rainEntry = lookupPackEntry(parsed, "/assets/bgs/root/%E9%9B%A8640x360.png");
    expect(rainEntry).not.toBeNull();
    expect(rainEntry!.mime).toBe("image/webp");
    expect(rainEntry!.length).toBe(64);

    expect(lookupPackEntry(parsed, "./assets/audio/bgm/ic/bgm00000.ogg?wa2-retry=1")).toEqual(e1);
    expect(normalizePackPath("/g/wa2/assets/audio/voice/root/v00727.ogg?wa2-retry=123#frag", "/g/wa2/")).toBe(
      "assets/audio/voice/root/v00727.ogg",
    );
    expect(normalizePackPath("./data/manifest.json?v=2")).toBe("data/manifest.json");

    // Full & Range slicing.
    const mediaChunk = pack1.chunks[e1!.chunkIdx].bytes;
    const full = sliceChunkRange(mediaChunk, e1!.offset, e1!.length, e1!.mime);
    expect(full.status).toBe(200);
    expect([...full.body]).toEqual([...sharedBytes]);
    expect(full.headers["Content-Type"]).toBe("audio/ogg");

    const partial = sliceChunkRange(mediaChunk, e1!.offset, e1!.length, e1!.mime, "bytes=2-5");
    expect(partial.status).toBe(206);
    expect([...partial.body]).toEqual([30, 40, 50, 60]);
    expect(partial.headers["Content-Range"]).toBe("bytes 2-5/10");

    const invalid = sliceChunkRange(mediaChunk, e1!.offset, e1!.length, e1!.mime, "bytes=99-120");
    expect(invalid.status).toBe(416);
  });

  test("losslessly gzips compressible text assets only when smaller and never byte-slices gzip", () => {
    expect(isCompressibleAsset("data/scenario/1001.json")).toBe(true);
    expect(isCompressibleAsset("data/scripts/root/1001.txt")).toBe(true);
    expect(isCompressibleAsset("manual/index.htm")).toBe(true);
    expect(isCompressibleAsset("index.html")).toBe(true);
    expect(isCompressibleAsset("assets/style.css")).toBe(true);
    expect(isCompressibleAsset("assets/app.js")).toBe(true);
    expect(isCompressibleAsset("assets/icon.svg")).toBe(true);
    expect(isCompressibleAsset("assets/data.xml")).toBe(true);
    expect(isCompressibleAsset("assets/app.js.map")).toBe(true);
    for (const skip of [
      "a.opus",
      "a.ogg",
      "a.avif",
      "a.webp",
      "a.png",
      "a.jpg",
      "a.mp4",
      "a.m4s",
      "a.wasm",
    ]) {
      expect(isCompressibleAsset(skip)).toBe(false);
    }

    const largeJson = Buffer.from(
      JSON.stringify({ lines: Array.from({ length: 80 }, (_, i) => `line-${i}`) }),
    );
    const tinyJson = Buffer.from("{}");
    const mediaBlob = Buffer.alloc(1024, 0x41); // highly compressible bytes, but .ogg must never be gzipped

    const packed = packIntoChunks(
      [
        {
          relPath: "data/scenario/1001.json",
          category: "data",
          chunkGroup: "volatile",
          dedupKey: sha256Buffer(largeJson),
          mime: "application/json; charset=utf-8",
          bytes: largeJson,
        },
        {
          relPath: "data/tiny.json",
          category: "data",
          chunkGroup: "volatile",
          dedupKey: sha256Buffer(tinyJson),
          mime: "application/json; charset=utf-8",
          bytes: tinyJson,
        },
        {
          relPath: "assets/audio/voice/root/v00001.ogg",
          category: "voice",
          chunkGroup: "media",
          dedupKey: sha256Buffer(mediaBlob),
          mime: "audio/ogg",
          bytes: mediaBlob,
        },
      ],
      { profile: "test", chunkSizeBytes: 1024 * 1024, dedupByHash: true },
    );

    const parsed = parsePackIndex(JSON.parse(JSON.stringify(packed.index)));
    const gzTuple = parsed.files["data/scenario/1001.json"];
    const tinyTuple = parsed.files["data/tiny.json"];
    const mediaTuple = parsed.files["assets/audio/voice/root/v00001.ogg"];

    expect(gzTuple).toHaveLength(5);
    expect(gzTuple[4]).toBe(1);
    expect(gzTuple[2]).toBeLessThan(largeJson.byteLength);
    expect(tinyTuple).toHaveLength(4);
    expect(mediaTuple).toHaveLength(4);

    expect(packed.gzip.entries).toBe(1);
    expect(packed.gzip.rawBytes).toBe(largeJson.byteLength);
    expect(packed.gzip.packedBytes).toBe(gzTuple[2]);
    expect(packed.gzip.savedBytes).toBe(largeJson.byteLength - gzTuple[2]);

    const entry = lookupPackEntry(parsed, "data/scenario/1001.json")!;
    expect(entry.enc).toBe(1);
    const volChunk = packed.chunks[entry.chunkIdx].bytes;
    const res = sliceChunkRange(volChunk, entry.offset, entry.length, entry.mime, "bytes=0-15", entry.enc);
    expect(res.status).toBe(200);
    expect(res.headers["Content-Encoding"]).toBe("gzip");
    expect(res.headers["Content-Length"]).toBe(String(entry.length));
    expect(res.headers.Vary).toBe("Accept-Encoding");
    expect(gunzipSync(res.body).equals(largeJson)).toBe(true);

    // Reject invalid encoding marker in pack-index.json.
    expect(() =>
      parsePackIndex({
        ...parsed,
        files: { "data/bad.json": [0, 0, 1, 0, 2] },
      }),
    ).toThrow(/Invalid pack encoding/);
  });

  test("gameroom-default profile matches confirmed B-tier parameters", () => {
    const profile = JSON.parse(
      readFileSync("tools/pack-profiles/gameroom-default.json", "utf8"),
    ) as PackProfile;
    expect(profile.chunkSizeMiB).toBe(20);
    expect(profile.audio.voice).toEqual({
      bitrate: "14k",
      application: "audio",
      channels: 1,
      compressionLevel: 10,
    });
    expect(profile.audio.bgm).toEqual({
      bitrate: "56k",
      application: "audio",
      compressionLevel: 10,
    });
    expect(profile.audio.se.short).toEqual({
      maxSec: 30,
      bitrate: "48k",
      application: "audio",
      compressionLevel: 10,
    });
    expect(profile.audio.se.mid).toEqual({
      maxSec: 120,
      bitrate: "32k",
      application: "audio",
      compressionLevel: 10,
    });
    expect(profile.audio.se.long).toEqual({
      bitrate: "40k",
      application: "audio",
      compressionLevel: 10,
    });
    expect(profile.images.bgs).toEqual({
      format: "avif",
      crf: 26,
      preset: 6,
      alphaFallback: { format: "webp", quality: 75, effort: 6 },
    });
    expect(profile.images.sprites).toEqual({
      format: "webp",
      quality: 75,
      effort: 6,
    });
    expect(profile.movies).toMatchObject({
      mode: "hls-lazy",
      drop480p: true,
      codec: "av1",
      crf: 28,
      preset: 6,
      audioBitrate: "128k",
      hlsTimeSec: 6,
    });
  });

  test("cache keys stay identical for unaffected categories when changing chunkSizeMiB or bgm bitrate", () => {
    const profileA = JSON.parse(
      readFileSync("tools/pack-profiles/gameroom-default.json", "utf8"),
    ) as PackProfile;
    const profileB: PackProfile = {
      ...profileA,
      chunkSizeMiB: 10,
      audio: {
        ...profileA.audio,
        bgm: { ...profileA.audio.bgm, bitrate: "96k" },
      },
    };

    const fakeHash = "a".repeat(64);
    expect(
      computeEncodeKey(fakeHash, {
        kind: "opus",
        bitrate: profileA.audio.voice.bitrate,
        application: profileA.audio.voice.application,
        channels: profileA.audio.voice.channels,
        compressionLevel: profileA.audio.voice.compressionLevel,
      }),
    ).toBe(
      computeEncodeKey(fakeHash, {
        kind: "opus",
        bitrate: profileB.audio.voice.bitrate,
        application: profileB.audio.voice.application,
        channels: profileB.audio.voice.channels,
        compressionLevel: profileB.audio.voice.compressionLevel,
      }),
    );

    expect(computeEncodeKey(fakeHash, selectSeEncodeSpec(profileA, 15))).toBe(
      computeEncodeKey(fakeHash, selectSeEncodeSpec(profileB, 15)),
    );

    // Changing BGM bitrate DOES invalidate the BGM key.
    expect(
      computeEncodeKey(fakeHash, {
        kind: "opus",
        bitrate: profileA.audio.bgm.bitrate,
        application: profileA.audio.bgm.application,
        compressionLevel: profileA.audio.bgm.compressionLevel,
      }),
    ).not.toBe(
      computeEncodeKey(fakeHash, {
        kind: "opus",
        bitrate: profileB.audio.bgm.bitrate,
        application: profileB.audio.bgm.application,
        compressionLevel: profileB.audio.bgm.compressionLevel,
      }),
    );
  });
});

describe("reachability pruner UI, Gallery & legacy IC backup coverage", () => {
  test("pruner keeps UI, Gallery, Calendar, Manual, Manifest, and legacy IC Gallery art", () => {
    const reach = collectReachableAssets(resolve("."), resolve("public"), manifest, { drop480p: true });

    // Critical UI / Title / Calendar / Gallery / Manual / Manifest assets must never be pruned.
    for (const required of [
      "assets/bgs/ic/T0000.png",
      "assets/bgs/root/T0000.png",
      "assets/bgs/root/T0010.png",
      "assets/bgs/root/T0020.png",
      "assets/bgs/root/T0101.png",
      "assets/bgs/root/T0201.png",
      "assets/bgs/root/sys_00000.png",
      "assets/bgs/root/sys_00001.png",
      "assets/bgs/root/sys_00010.png",
      "assets/bgs/root/sys_00011.png",
      "assets/bgs/root/sys_00200.png",
      "assets/bgs/root/sys_03000.png",
      "assets/bgs/root/sys_04010.png",
      "assets/bgs/patch/sys_01010.png",
      "assets/bgs/root/calender_00.png",
      "assets/bgs/root/calender_01.png",
      "assets/bgs/root/calender_10.png",
      "assets/bgs/root/calender_11.png",
      "assets/bgs/ic/tv100100.png",
      "assets/bgs/root/weather.png",
      `assets/audio/voice/${manifest.sound.sample}.ogg`,
      "data/manifest.json",
      "manual/index.htm",
      "manual/thanks.htm",
      "assets/movies/mv000.mp4",
    ]) {
      expect(reach.reachable.has(required), `Missing required asset: ${required}`).toBe(true);
    }

    // Legacy IC Gallery fallback art (ic/v* and ic_bak/b*) must be kept whenever root/bak art is reachable.
    let icCounterpartCount = 0;
    for (const rel of reach.reachable) {
      const m = /^assets\/bgs\/(root|bak)\/([bv]\d+)\.png$/i.exec(rel);
      if (!m) continue;
      const name = m[2];
      const icArchive = name[0].toLowerCase() === "b" ? "ic_bak" : "ic";
      if (manifest.bgs[icArchive]?.includes(name)) {
        icCounterpartCount++;
        expect(
          reach.reachable.has(`assets/bgs/${icArchive}/${name}.png`),
          `Missing legacy IC gallery counterpart: ${icArchive}/${name}.png`,
        ).toBe(true);
      }
    }
    expect(icCounterpartCount).toBeGreaterThan(0);
  });
});
