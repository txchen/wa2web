// Instantiate the WASM decoder only for a browser missing native Opus.
// decodeFile resets the decoder after each complete file.
import { OggOpusDecoder } from "ogg-opus-decoder";

const decoder = new OggOpusDecoder();
self.onmessage = async ({ data }: MessageEvent<ArrayBuffer>) => {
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
  }
};
