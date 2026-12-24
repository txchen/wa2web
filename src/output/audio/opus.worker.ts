// Instantiate the WASM decoder only for a browser missing native Opus.
// Each job owns its worker, so cancelling a long track releases its heap.
import { OggOpusDecoder } from "ogg-opus-decoder";

self.onmessage = async ({ data }: MessageEvent<ArrayBuffer>) => {
  const decoder = new OggOpusDecoder();
  try {
    await decoder.ready;
    const { channelData, sampleRate, samplesDecoded } = await decoder.decodeFile(new Uint8Array(data));
    if (!channelData.length || !samplesDecoded || !sampleRate) throw new Error("Empty audio");
    self.postMessage(
      { channelData, sampleRate, samplesDecoded },
      { transfer: channelData.map((channel) => channel.buffer as ArrayBuffer) },
    );
  } catch {
    self.postMessage({ failed: true });
  } finally {
    decoder.free();
  }
};
