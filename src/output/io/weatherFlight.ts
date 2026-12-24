import type { Weather } from "../../core/weather.ts";

// Version 1 weather snapshot. The number of live particles bounds every
// read before decoding. The header carries kind/version, signed velocities,
// spawn counter, generator state and fractional simulation time.
export const flightHeader=20;
export const flightStride=(kind:number)=>kind===1?15:kind===3?14:kind===4?25:23;
export function readFlight(w:Weather) {
  const live=w.live;
  if (![1,3,4,6].includes(w.kind) || w.variant || live===undefined || !Number.isInteger(live) ||
      live<0 || live>400 || typeof w.flight!=="string") return;
  const stride=flightStride(w.kind),size=flightHeader+live*stride;
  if (w.flight.length!==4*Math.ceil(size/3)) return;
  try {
    const text=atob(w.flight);
    if (text.length!==size || btoa(text)!==w.flight) return;
    const data=new DataView(Uint8Array.from(text,c=>c.charCodeAt(0)).buffer);
    if (data.getUint8(0)!==(16|w.kind) || data.getUint8(3)!==0 ||
        Math.abs(data.getInt8(1))>100 || Math.abs(data.getInt8(2))>100 ||
        !(Math.abs(data.getFloat64(12,true))<=1)) return;
    for(let i=flightHeader;i<size;i+=stride) {
      if(w.kind===4 || w.kind===6) {
        const phase=data.getFloat32(i+5,true);
        if (data.getUint8(i+4)>3 || !(Math.abs(phase)<1024)) return;
        const a=data.getFloat32(i+13,true),b=data.getFloat32(i+17,true);
        if(w.kind===4) {
          const factor=Math.abs(data.getFloat32(i+21,true));
          if (!(a>=100 && a<1400 && Math.abs(b)<120 && factor>=.4 && factor<=2)) return;
        } else {
          const speed=data.getUint16(i+21,true);
          if (!(Math.abs(a)<65536 && Math.abs(b)<65536 && speed>=100 && speed<500)) return;
        }
        continue;
      }
      const type=data.getUint8(i+12);
      if (w.kind===1 ? type>2 || data.getUint16(i+13,true)>=2304 :
          !(type<16 || type>=192 && type<240 || type>=248)) return;
      for (const offset of [i,i+4]) if (!(Math.abs(data.getFloat32(offset,true))<4096)) return;
      for (const offset of [i+8,i+10]) {
        const speed=data.getUint16(offset,true);
        if (speed<100 || speed>3400) return;
      }
    }
    return data;
  } catch { return; }
}
