import { inflateSync } from "node:zlib";

export interface PngInfo {
  width: number;
  height: number;
  bitDepth: number;
  colorType: number;
  interlace: number;
  hasAlpha: boolean;
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/** Inspect PNG IHDR + chunks + decoded alpha channel to detect real transparency (any pixel with alpha < 255). */
export function inspectPng(buf: Uint8Array): PngInfo {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (buf.byteLength < 33 || view.getUint32(0) !== 0x89504e47 || view.getUint32(4) !== 0x0d0a1a0a) {
    throw new Error("Not a valid PNG buffer");
  }
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  const bitDepth = buf[24];
  const colorType = buf[25];
  const interlace = buf[28];

  const idats: Uint8Array[] = [];
  let trns: Uint8Array | null = null;
  let offset = 8;
  while (offset + 12 <= buf.byteLength) {
    const length = view.getUint32(offset);
    const type = String.fromCharCode(buf[offset + 4], buf[offset + 5], buf[offset + 6], buf[offset + 7]);
    const data = buf.subarray(offset + 8, offset + 8 + length);
    if (type === "IDAT") idats.push(data);
    else if (type === "tRNS") trns = data;
    else if (type === "IEND") break;
    offset += 12 + length;
  }

  let hasAlpha = false;
  if (colorType === 0 || colorType === 2) {
    hasAlpha = trns !== null;
  } else if (colorType === 3) {
    if (trns) {
      for (let i = 0; i < trns.length; i++) {
        if (trns[i] < 255) {
          hasAlpha = true;
          break;
        }
      }
    }
  } else if (colorType === 4 || colorType === 6) {
    if (interlace !== 0) {
      hasAlpha = true;
    } else {
      const channels = colorType === 6 ? 4 : 2;
      const bpp = Math.max(1, Math.ceil((channels * bitDepth) / 8));
      const rowBytes = Math.ceil((width * channels * bitDepth) / 8);
      const raw = inflateSync(Buffer.concat(idats));
      let prev = new Uint8Array(rowBytes);
      let cur = new Uint8Array(rowBytes);
      let pos = 0;
      outer: for (let y = 0; y < height; y++) {
        const filter = raw[pos++];
        for (let x = 0; x < rowBytes; x++) {
          const byte = raw[pos++];
          const a = x >= bpp ? cur[x - bpp] : 0;
          const b = prev[x];
          const c = x >= bpp ? prev[x - bpp] : 0;
          let v = byte;
          if (filter === 1) v = (byte + a) & 0xff;
          else if (filter === 2) v = (byte + b) & 0xff;
          else if (filter === 3) v = (byte + ((a + b) >> 1)) & 0xff;
          else if (filter === 4) v = (byte + paethPredictor(a, b, c)) & 0xff;
          cur[x] = v;
        }
        if (bitDepth === 8) {
          for (let x = bpp - 1; x < rowBytes; x += bpp) {
            if (cur[x] < 255) {
              hasAlpha = true;
              break outer;
            }
          }
        } else if (bitDepth === 16) {
          for (let x = bpp - 2; x < rowBytes; x += bpp) {
            if (cur[x] < 255 || cur[x + 1] < 255) {
              hasAlpha = true;
              break outer;
            }
          }
        }
        const swap = prev;
        prev = cur;
        cur = swap;
      }
    }
  }

  return { width, height, bitDepth, colorType, interlace, hasAlpha };
}

/** SVT-AV1 requires width/height >= 64 and even dimensions for 4:2:0 without padding distortion. */
export function canEncodeAvifSafely(info: PngInfo): boolean {
  if (info.hasAlpha) return false;
  return info.width >= 64 && info.height >= 64 && (info.width & 1) === 0 && (info.height & 1) === 0;
}

/** Fast duration probe for RIFF/WAV and Ogg (Vorbis / Opus) audio buffers without spawning ffprobe. */
export function probeAudioDuration(buf: Uint8Array): number | null {
  if (buf.byteLength < 28) return null;
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const magic = view.getUint32(0);

  // RIFF/WAVE
  if (magic === 0x52494646 && view.getUint32(8) === 0x57415645) {
    let byteRate = 0;
    let dataSize = 0;
    let pos = 12;
    while (pos + 8 <= buf.byteLength) {
      const id = view.getUint32(pos);
      const size = view.getUint32(pos + 4, true);
      if (id === 0x666d7420 && pos + 8 + 12 <= buf.byteLength) {
        byteRate = view.getUint32(pos + 8 + 8, true);
      } else if (id === 0x64617461) {
        dataSize = size;
      }
      pos += 8 + size + (size & 1);
    }
    if (byteRate > 0 && dataSize > 0) return dataSize / byteRate;
    return null;
  }

  // OggS (Vorbis or Opus)
  if (magic === 0x4f676753) {
    const segCount = buf[26];
    const head = 27 + segCount;
    if (head + 16 > buf.byteLength) return null;
    let rate = 0;
    let preSkip = 0;
    if (view.getUint32(head) === 0x01766f72 && view.getUint16(head + 4) === 0x6269 && buf[head + 6] === 0x73) {
      rate = view.getUint32(head + 12, true);
    } else if (
      head + 19 <= buf.byteLength &&
      view.getUint32(head) === 0x4f707573 &&
      view.getUint32(head + 4) === 0x48656164
    ) {
      rate = 48000;
      preSkip = view.getUint16(head + 10, true);
    }
    if (!rate) return null;

    // Scan backwards for the last OggS page with valid granule position.
    const searchStart = Math.max(0, buf.byteLength - 65536);
    for (let i = buf.byteLength - 27; i >= searchStart; i--) {
      if (buf[i] === 0x4f && buf[i + 1] === 0x67 && buf[i + 2] === 0x67 && buf[i + 3] === 0x53 && buf[i + 4] === 0) {
        const lo = view.getUint32(i + 6, true);
        const hi = view.getUint32(i + 10, true);
        if (lo === 0xffffffff && hi === 0xffffffff) continue;
        const granule = hi * 4294967296 + lo;
        if (granule > preSkip) return (granule - preSkip) / rate;
      }
    }
  }

  return null;
}
