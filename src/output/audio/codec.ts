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

type Codec = "opus" | "vorbis";

class Decoder {
  private worker?: Worker;
  private idle?: ReturnType<typeof setTimeout>;
  private queue: (() => void)[] = [];

  close() {
    clearTimeout(this.idle);
    if (!this.worker) return;
    this.worker.onmessage = this.worker.onerror = this.worker.onmessageerror = null;
    this.worker.terminate();
    this.worker = undefined;
  }

  decode(codec: Codec, context: AudioContext, raw: ArrayBuffer, signal: AbortSignal): Promise<AudioBuffer> {
    return new Promise((resolve, reject) => {
      let timeout: ReturnType<typeof setTimeout>;
      const finish = (error?: unknown, buffer?: AudioBuffer) => {
        const index = this.queue.indexOf(start);
        if (index < 0) return;
        this.queue.splice(index, 1);
        clearTimeout(timeout);
        signal.removeEventListener("abort", cancel);
        if (buffer) resolve(buffer);
        else reject(error);
        if (index !== 0) return; // Cancelled while queued.
        if (!buffer) this.close();
        if (this.queue.length) this.queue[0]();
        else if (this.worker) {
          this.worker.onmessage = null;
          this.worker.onerror = this.worker.onmessageerror = () => this.close();
          this.idle = setTimeout(() => this.close(), 25000);
        }
      };
      const cancel = () => finish(new DOMException("Cancelled", "AbortError"));
      const fail = () => finish(new Error("Unable to decode Ogg " + codec));
      const start = () => {
        clearTimeout(this.idle);
        try {
          const worker = this.worker ??= new Worker(workerUrl(codec), { type: "module" });
          timeout = setTimeout(fail, 30000);
          worker.onerror = worker.onmessageerror = fail;
          worker.onmessage = ({data}: MessageEvent<Pcm>) => {
            if (data.failed) return fail();
            try {
              const buffer = context.createBuffer(data.channelData.length, data.samplesDecoded, data.sampleRate);
              data.channelData.forEach((channel, i) => buffer.getChannelData(i).set(channel));
              finish(undefined, buffer);
            } catch (error) { finish(error); }
          };
          worker.postMessage(raw, [raw]);
        } catch (error) { finish(error); }
      };
      signal.addEventListener("abort", cancel, { once: true });
      if (this.queue.push(start) === 1) start();
    });
  }
}

const decoders = { opus: new Decoder(), vorbis: new Decoder() };

let nativeVorbis: boolean | undefined;
let nativeOpus: boolean | undefined;

export function resetCodecSupport() {
  decoders.opus.close();
  decoders.vorbis.close();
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
  reload?: () => Promise<ArrayBuffer>,
) {
  signal.throwIfAborted();
  const codec = detectOggCodec(raw);
  if (codec === "other") return context.decodeAudioData(raw);
  const known = codec === "opus" ? nativeOpus : nativeVorbis;
  if (known !== false) {
    // decodeAudioData detaches its input, including on some failed decodes.
    try {
      const result = await context.decodeAudioData(raw);
      if (codec === "opus") nativeOpus = true;
      else nativeVorbis = true;
      if (!voiceSeconds || playableVoice(result, voiceSeconds)) return result;
    } catch (error) {
      if (known && !voiceSeconds) throw error;
    }
  }
  signal.throwIfAborted();
  if (!raw.byteLength) {
    if (!reload) throw new Error("Detached audio input");
    raw = await reload();
    signal.throwIfAborted();
  }
  const result = await decoders[codec].decode(codec, context, raw, signal);
  if (voiceSeconds && !playableVoice(result, voiceSeconds)) throw new Error("Invalid decoded voice");
  // One bad native result must not force all subsequent voices onto workers.
  if (codec === "opus") nativeOpus ??= false;
  else nativeVorbis ??= false;
  return result;
}
