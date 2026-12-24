import { readFileSync } from "node:fs";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import { voiceDuration } from "../src/core/voiceDelivery";
import { decodeClip, detectOggCodec, playableVoice, resetCodecSupport } from "../src/output/audio/codec";

const crcTable = Uint32Array.from({ length: 256 }, (_, byte) => {
  let crc = byte << 24;
  for (let bit = 0; bit < 8; bit++) crc = (crc << 1) ^ ((crc >>> 31) * 0x04c11db7);
  return crc;
});

function buildOggPage(opts: {
  headerType: number;
  granule: number;
  serial: number;
  seq: number;
  payload: Uint8Array;
}): Uint8Array {
  const { headerType, granule, serial, seq, payload } = opts;
  const segs: number[] = [];
  let rem = payload.length;
  while (rem >= 255) {
    segs.push(255);
    rem -= 255;
  }
  segs.push(rem);
  const page = new Uint8Array(27 + segs.length + payload.length);
  const view = new DataView(page.buffer);
  view.setUint32(0, 0x4f676753); // "OggS"
  page[4] = 0;
  page[5] = headerType;
  view.setUint32(6, granule >>> 0, true);
  view.setUint32(10, 0, true);
  view.setUint32(14, serial >>> 0, true);
  view.setUint32(18, seq >>> 0, true);
  view.setUint32(22, 0, true);
  page[26] = segs.length;
  page.set(segs, 27);
  page.set(payload, 27 + segs.length);

  let crc = 0;
  for (let i = 0; i < page.length; i++) {
    crc = (crc << 8) ^ crcTable[(crc >>> 24) ^ page[i]];
  }
  view.setUint32(22, crc >>> 0, true);
  return page;
}

function concatBytes(...arrays: Uint8Array[]): ArrayBuffer {
  const total = arrays.reduce((sum, a) => sum + a.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const a of arrays) {
    out.set(a, off);
    off += a.length;
  }
  return out.buffer;
}

function makeFakeVorbisOgg(sampleRate = 44100, durationSec = 1.5): ArrayBuffer {
  const idHeader = new Uint8Array(30);
  const view = new DataView(idHeader.buffer);
  idHeader.set([0x01, 0x76, 0x6f, 0x72, 0x62, 0x69, 0x73], 0); // "\x01vorbis"
  view.setUint32(12, sampleRate, true);
  const page0 = buildOggPage({ headerType: 2, granule: 0, serial: 42, seq: 0, payload: idHeader });
  const page1 = buildOggPage({
    headerType: 4,
    granule: Math.round(sampleRate * durationSec),
    serial: 42,
    seq: 1,
    payload: new Uint8Array([1, 2, 3, 4]),
  });
  return concatBytes(page0, page1);
}

function makeFakeOpusOgg(preSkip = 312, durationSec = 2.0): ArrayBuffer {
  const head = new Uint8Array(19);
  const view = new DataView(head.buffer);
  head.set([0x4f, 0x70, 0x75, 0x73, 0x48, 0x65, 0x61, 0x64], 0); // "OpusHead"
  head[8] = 1; // version
  head[9] = 1; // mono
  view.setUint16(10, preSkip, true);
  view.setUint32(12, 48000, true);
  const page0 = buildOggPage({ headerType: 2, granule: 0, serial: 99, seq: 0, payload: head });
  const page1 = buildOggPage({
    headerType: 4,
    granule: preSkip + Math.round(48000 * durationSec),
    serial: 99,
    seq: 1,
    payload: new Uint8Array([5, 6, 7, 8]),
  });
  return concatBytes(page0, page1);
}

function makeFakeRiff(): ArrayBuffer {
  const buf = new Uint8Array(44);
  buf.set([0x52, 0x49, 0x46, 0x46], 0); // "RIFF"
  buf.set([0x57, 0x41, 0x56, 0x45], 8); // "WAVE"
  return buf.buffer;
}

function makeFakeAudioBuffer(durationSec: number, sampleRate = 48000, amplitude = 0.25): AudioBuffer {
  const length = Math.round(durationSec * sampleRate);
  const channel = new Float32Array(length);
  channel.fill(amplitude);
  return {
    duration: durationSec,
    length,
    numberOfChannels: 1,
    sampleRate,
    getChannelData: () => channel,
  } as unknown as AudioBuffer;
}

afterEach(() => {
  resetCodecSupport();
  vi.unstubAllGlobals();
});

describe("detectOggCodec & voiceDuration", () => {
  test("detects Ogg Opus, Ogg Vorbis, and RIFF/other from magic bytes", () => {
    expect(detectOggCodec(makeFakeOpusOgg())).toBe("opus");
    expect(detectOggCodec(makeFakeVorbisOgg())).toBe("vorbis");
    expect(detectOggCodec(makeFakeRiff())).toBe("other");
    expect(detectOggCodec(new ArrayBuffer(8))).toBe("other");

    const realVorbis = readFileSync("public/assets/audio/voice/root/v00727.ogg");
    const realAb = realVorbis.buffer.slice(
      realVorbis.byteOffset,
      realVorbis.byteOffset + realVorbis.byteLength,
    );
    expect(detectOggCodec(realAb)).toBe("vorbis");
    expect(voiceDuration(realAb)).toBeGreaterThan(0.5);
  });

  test("voiceDuration validates CRC and computes duration for both Vorbis and Opus with preSkip", () => {
    const vorbis = makeFakeVorbisOgg(44100, 1.5);
    expect(voiceDuration(vorbis)).toBeCloseTo(1.5, 4);

    const opus = makeFakeOpusOgg(312, 2.25);
    expect(voiceDuration(opus)).toBeCloseTo(2.25, 4);

    // Corrupting any byte breaks CRC validation.
    const corrupt = new Uint8Array(opus.slice(0));
    corrupt[corrupt.length - 1] ^= 1;
    expect(voiceDuration(corrupt.buffer)).toBe(false);
  });

  test("playableVoice validates duration tolerance and audible samples", () => {
    expect(playableVoice(makeFakeAudioBuffer(2.0), 2.02)).toBe(true);
    expect(playableVoice(makeFakeAudioBuffer(2.0), 2.2)).toBe(false);
    expect(playableVoice(makeFakeAudioBuffer(2.0, 48000, 0), 2.0)).toBe(false);
  });
});

describe("decodeClip independent nativeOpus / nativeVorbis tracking", () => {
  test("tracks native Opus and native Vorbis support independently and dispatches correct worker", async () => {
    const workerUrls: string[] = [];

    class MockWorker {
      onmessage: ((e: MessageEvent) => void) | null = null;
      onerror: (() => void) | null = null;
      onmessageerror: (() => void) | null = null;
      constructor(url: string) {
        workerUrls.push(String(url));
      }
      postMessage() {
        queueMicrotask(() => {
          const pcm = new Float32Array(48000);
          pcm.fill(0.1);
          this.onmessage?.({
            data: { channelData: [pcm], sampleRate: 48000, samplesDecoded: 48000 },
          } as MessageEvent);
        });
      }
      terminate() {}
    }
    vi.stubGlobal("Worker", MockWorker);

    const nativeCalls: string[] = [];
    const ctx = {
      createBuffer(channels: number, length: number, sampleRate: number) {
        const data = Array.from({ length: channels }, () => new Float32Array(length));
        return {
          duration: length / sampleRate,
          length,
          numberOfChannels: channels,
          sampleRate,
          getChannelData: (i: number) => data[i],
        } as unknown as AudioBuffer;
      },
      async decodeAudioData(raw: ArrayBuffer) {
        const kind = detectOggCodec(raw);
        nativeCalls.push(kind);
        // Simulate Safari: native Opus fails, native Vorbis succeeds (or vice versa).
        if (kind === "opus") throw new DOMException("No native Opus", "EncodingError");
        return makeFakeAudioBuffer(1.0);
      },
    } as unknown as AudioContext;

    const ac = new AbortController();

    // First Opus clip tries native, fails, falls back to opus.worker.ts, caches nativeOpus=false.
    const op1 = await decodeClip(ctx, makeFakeOpusOgg(312, 1.0), ac.signal, 1.0);
    expect(op1.duration).toBeCloseTo(1.0, 2);
    expect(nativeCalls).toEqual(["opus"]);
    expect(workerUrls).toHaveLength(1);
    expect(workerUrls[0]).toContain("opus.worker");

    // Second Opus clip skips native decodeAudioData completely and goes straight to opus.worker.ts!
    await decodeClip(ctx, makeFakeOpusOgg(312, 1.0), ac.signal, 1.0);
    expect(nativeCalls).toEqual(["opus"]);
    expect(workerUrls).toHaveLength(2);

    // Vorbis still uses native decodeAudioData independently (zero vorbis worker!).
    const vb1 = await decodeClip(ctx, makeFakeVorbisOgg(44100, 1.0), ac.signal, 1.0);
    expect(vb1.duration).toBeCloseTo(1.0, 2);
    expect(nativeCalls).toEqual(["opus", "vorbis"]);
    expect(workerUrls).toHaveLength(2);

    // RIFF bypasses Ogg workers completely.
    await decodeClip(ctx, makeFakeRiff(), ac.signal);
    expect(nativeCalls).toEqual(["opus", "vorbis", "other"]);
    expect(workerUrls).toHaveLength(2);
  });
});
