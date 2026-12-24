// DecodeAudioData can accept a truncated Ogg or skip a damaged page.
// Validate each recording before first playback.
const crcTable=Uint32Array.from({length:256},(_,byte)=>{
  let crc=byte<<24;
  for (let bit=0;bit<8;bit++) crc=(crc<<1)^((crc>>>31)*0x04c11db7);
  return crc;
});
export function intactVoice(raw:ArrayBuffer) {
  return !!voiceDuration(raw);
}

// Read the Vorbis/Opus sample rate and final granule position while checking
// pages. Neither the native decoder nor a resampled AudioBuffer is the source
// of truth for the recording's duration.
export function voiceDuration(raw:ArrayBuffer) {
  const view=new DataView(raw),bytes=new Uint8Array(raw);
  let serial=0,rate=0,preSkip=0;
  for (let start=0,seq=0;start+27<=bytes.length;seq++) {
    if (view.getUint32(start)!==0x4f676753 || bytes[start+4]!==0 ||
        view.getUint32(start+18,true)!==seq) return false;
    if (!seq) serial=view.getUint32(start+14,true);
    if (view.getUint32(start+14,true)!==serial || !!(bytes[start+5]&2)!==(seq===0)) return false;
    const head=start+27+bytes[start+26];
    if (head>bytes.length) return false;
    let end=head;
    for (let i=start+27;i<head;i++) end+=bytes[i];
    if (end>bytes.length) return false;
    if (!seq) {
      if (end-head>=16 && view.getUint32(head)===0x01766f72 && view.getUint16(head+4)===0x6269 &&
          bytes[head+6]===0x73) {
        rate=view.getUint32(head+12,true);
        preSkip=0;
      } else if (end-head>=19 && view.getUint32(head)===0x4f707573 && view.getUint32(head+4)===0x48656164 &&
          bytes[head+8]===1) {
        rate=48000;
        preSkip=view.getUint16(head+10,true);
      } else return false;
      if (!rate) return false;
    }
    let crc=0;
    for (let i=start;i<end;i++) {
      const value=i>=start+22 && i<start+26 ? 0 : bytes[i];
      crc=(crc<<8)^crcTable[(crc>>>24)^value];
    }
    if ((crc>>>0)!==view.getUint32(start+22,true)) return false;
    if (bytes[start+5]&4) {
      if (end!==bytes.length || view.getUint32(start+10,true)!==0) return false;
      const granule=view.getUint32(start+6,true);
      if (granule<=preSkip) return false;
      return (granule-preSkip)/rate;
    }
    start=end;
  }
  return false;
}

export class VoiceIntegrityError extends Error {}

export function voiceFailure(error:unknown, online?:boolean) {
  if (error instanceof VoiceIntegrityError) return "integrity";
  if (error instanceof Error) {
    if (error.name==="NotAllowedError") return "blocked";
    if (error.name==="EncodingError" || error.name==="NotSupportedError") return "decode";
    if (error.name==="TimeoutError") return "timeout";
  }
  const status=(error as {status?:number}|null)?.status;
  if (status===404 || status===410 || status===200) return "missing";
  if (online===false) return "offline";
  if (status || error instanceof TypeError || error instanceof Error && error.name==="NetworkError") return "network";
  return "unknown";
}
