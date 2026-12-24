// RIFF effects, Ogg Vorbis, and Ogg Opus clips share a legacy .ogg URL suffix.
type Pcm = { failed?: boolean; channelData: Float32Array[]; sampleRate: number; samplesDecoded: number };
export type OggCodec = "opus" | "vorbis" | "other";

export function detectOggCodec(raw: ArrayBuffer): OggCodec {
  if (raw.byteLength < 28) return "other";
  const view = new DataView(raw);
  if (view.getUint32(0) !== 0x4f676753) return "other";
  const bytes = new Uint8Array(raw);
  const head = 27 + bytes[26];
  if (head + 7 > bytes.length) return "other";
  if (
    view.getUint32(head) === 0x01766f72 &&
    view.getUint16(head + 4) === 0x6269 &&
    bytes[head + 6] === 0x73
  ) {
    return "vorbis";
  }
  if (
    head + 8 <= bytes.length &&
    view.getUint32(head) === 0x4f707573 &&
    view.getUint32(head + 4) === 0x48656164
  ) {
    return "opus";
  }
  return "other";
}

function workerUrl(codec: "vorbis" | "opus"): string {
  // Resolve the bundled URL only on fallback. Plain Node imports used by
  // audio tests must not evaluate the browser worker module.
  if (codec === "opus") {
    return import.meta.glob<string>("./opus.worker.ts", {
      eager: true,
      query: "?worker&url",
      import: "default",
    })["./opus.worker.ts"];
  }
  return import.meta.glob<string>("./vorbis.worker.ts", {
    eager: true,
    query: "?worker&url",
    import: "default",
  })["./vorbis.worker.ts"];
}

function decodeInWorker(
  codec: "vorbis" | "opus",
  context: AudioContext,
  raw: ArrayBuffer,
  signal: AbortSignal,
): Promise<AudioBuffer> {
  return new Promise((resolve, reject) => {
    const url = workerUrl(codec);
    const worker = new Worker(url, { type: "module" });
    const close = () => {
      clearTimeout(timeout);
      signal.removeEventListener("abort", cancel);
      worker.terminate();
    };
    const fail = () => {
      close();
      reject(new Error(codec === "opus" ? "Unable to decode Ogg Opus" : "Unable to decode Ogg Vorbis"));
    };
    const cancel = () => {
      close();
      reject(new DOMException("Cancelled", "AbortError"));
    };
    const timeout = setTimeout(fail, 30000);
    signal.addEventListener("abort", cancel, { once: true });
    worker.onerror = fail;
    worker.onmessageerror = fail;
    worker.onmessage = ({ data }: MessageEvent<Pcm>) => {
      if (data.failed) return fail();
      close();
      try {
        const buffer = context.createBuffer(data.channelData.length, data.samplesDecoded, data.sampleRate);
        data.channelData.forEach((channel, i) => buffer.getChannelData(i).set(channel));
        resolve(buffer);
      } catch (error) {
        reject(error);
      }
    };
    worker.postMessage(raw, [raw]);
  });
}

let nativeVorbis: boolean | undefined;
let nativeOpus: boolean | undefined;

export function resetCodecSupport() {
  nativeVorbis = undefined;
  nativeOpus = undefined;
}

// All shipped voice recordings contain audible samples. Leave music, sound
// effects and intentionally partial music prefixes out of this check.
// Tolerate Vorbis/Opus block padding and browser sample-rate conversion.
export function playableVoice(buffer: AudioBuffer, seconds: number) {
  if (!(Math.abs(buffer.duration - seconds) < 0.06)) return false;
  for (let i = 0; i < buffer.numberOfChannels; i++) {
    const samples = buffer.getChannelData(i);
    for (let j = 0; j < samples.length; j++) if (Math.abs(samples[j]) > 1e-5) return true;
  }
  return false;
}

export async function decodeClip(
  context: AudioContext,
  raw: ArrayBuffer,
  signal: AbortSignal,
  voiceSeconds?: number,
) {
  signal.throwIfAborted();
  const codec = detectOggCodec(raw);
  if (codec === "other") return context.decodeAudioData(raw);
  const known = codec === "opus" ? nativeOpus : nativeVorbis;
  if (known !== false) {
    // decodeAudioData detaches its input, including on some failed decodes.
    try {
      const result = await context.decodeAudioData(known && !voiceSeconds ? raw : raw.slice(0));
      if (codec === "opus") nativeOpus = true;
      else nativeVorbis = true;
      if (!voiceSeconds || playableVoice(result, voiceSeconds)) return result;
    } catch (error) {
      if ((known && !voiceSeconds) || raw.byteLength === 0) throw error;
    }
  }
  signal.throwIfAborted();
  const result = await decodeInWorker(codec, context, raw, signal);
  if (voiceSeconds && !playableVoice(result, voiceSeconds)) throw new Error("Invalid decoded voice");
  // One bad native result must not force all subsequent voices onto workers.
  if (codec === "opus") nativeOpus ??= false;
  else nativeVorbis ??= false;
  return result;
}
