/** Reversible WA2P filter for the PCM16 WAVE effects stored with .ogg names. */
import { promisify } from "node:util";
import { deflate } from "node:zlib";

const compress = promisify(deflate);
const HEADER = 20;

function layout(wav) {
  if (wav.length < 44 || wav.toString("latin1", 0, 4) !== "RIFF" ||
      wav.toString("latin1", 8, 12) !== "WAVE") return;
  // Some original RIFF lengths include an extra 8 bytes or exclude a
  // trailing record. Validate the data span against the physical file.
  let channels;
  for (let p = 12; p + 8 <= wav.length;) {
    const type = wav.toString("latin1", p, p + 4);
    const size = wav.readUInt32LE(p + 4);
    const start = p + 8;
    if (start + size > wav.length) return;
    if (type === "fmt ") {
      if (channels || size < 16 || wav.readUInt16LE(start) !== 1) return;
      channels = wav.readUInt16LE(start + 2);
      const rate = wav.readUInt32LE(start + 4);
      if ((channels !== 1 && channels !== 2) || !rate || wav.readUInt16LE(start + 14) !== 16 ||
          wav.readUInt16LE(start + 12) !== channels * 2 ||
          wav.readUInt32LE(start + 8) !== rate * channels * 2) return;
    } else if (type === "data") {
      if (!channels || !size || size % (channels * 2)) return;
      return { start, frames: size / (channels * 2), channels };
    }
    p = start + size + (size & 1);
  }
}

// Return undefined when preserving the original file is preferable.
export async function encodePcmEffect(wav, level=1) {
  const info = layout(wav);
  if (!info) return;
  const { start, frames, channels } = info;
  const filtered = Buffer.from(wav);
  for (let c = 0; c < channels; c++) {
    const plane = start + c * 2 * frames;
    let prev = 0, prev2 = 0;
    for (let frame = 0; frame < frames; frame++) {
      const p = start + 2 * (frame * channels + c);
      // First L, then R-L. All prediction errors wrap as signed int16.
      const sample = wav.readUInt16LE(p) - (c ? wav.readUInt16LE(p - 2) : 0);
      const delta = (sample - 2 * prev + prev2) << 16 >> 16;
      const zigzag = (delta << 1) ^ (delta >> 31);
      filtered[plane + frame] = zigzag & 255;
      filtered[plane + frames + frame] = zigzag >>> 8;
      prev2 = prev;
      prev = sample;
    }
  }
  const payload = await compress(filtered, { level });
  if (payload.length + HEADER >= wav.length) return;
  const header = Buffer.alloc(HEADER);
  header.write("WA2P");
  header.writeUInt32LE(wav.length, 4);
  header.writeUInt32LE(start, 8);
  header.writeUInt32LE(frames, 12);
  header.writeUInt32LE(channels, 16);
  return Buffer.concat([header, payload]);
}
