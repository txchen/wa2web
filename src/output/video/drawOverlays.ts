import { bgUrl, getImage, type Manifest } from "../io/manifest.ts";
import { rainSheet } from "../../core/weather.ts";
import { FRAME, VISUAL_EPSILON_MS, frameAt, opacityAt, rectAt, type Layers } from "../../core/overlays.ts";
import { drawBlended } from "./blend.ts";

// The original rain atlas contains tightly cropped half-resolution frames.
// Its per-frame origin compensates for trimming, including asymmetric margins.
export function drawRain(ctx: CanvasRenderingContext2D, m: Manifest, scope: string, ms: number) {
  const name = rainSheet;
  const anim = m.animations?.[name];
  const url = anim && bgUrl(m,scope,name);
  const image = url && getImage(url);
  if (!anim || !image || !image.naturalWidth) return false;
  const [x,y,w,h,dx,dy] = frameAt(anim,ms);
  ctx.drawImage(image,x,y,w,h,640+dx*2,360+dy*2,w*2,h*2);
  return true;
}

// Resolve all slots in z order. The stage reports unfinished layers while
// drawOverlays paints each ready slot at the current script time.
export function prepareOverlays(m:Manifest, scope:string, layers:Layers) {
  return Object.values(layers).sort((a,b)=>a.z-b.z).map(layer=>{
    const url=bgUrl(m,scope,layer.name);
    return {layer,url,image:url ? getImage(url) : undefined};
  });
}

export function drawOverlays(ctx: CanvasRenderingContext2D, m: Manifest,
                             stack: ReturnType<typeof prepareOverlays>, now: number, animated: boolean,
                             weather?: {back?:()=>void; front:()=>void}) {
  let redraw=false;
  // Local snow and petals use z=1 and z=10 in the same render target
  // as scene layers. Persistent snow also precedes foreground steam:
  // both at 0x1043, with higher object IDs (snow) drawn first.
  let back=weather?.back, front=weather?.front;
  for (const {layer,url,image} of stack) {
    if (back && layer.z>1) { back(); back=undefined; }
    if (front && layer.z>10) { front(); front=undefined; }
    if (!image || !image.naturalWidth) {
      if (url) redraw=true;
      continue;
    }
    const time = animated ? now : Infinity;
    if ((layer.move && time+VISUAL_EPSILON_MS<layer.move.at+layer.move.frames*FRAME) ||
        layer.fades.some(f=>time+VISUAL_EPSILON_MS<f.at+f.duration)) redraw=true;
    const opacity = opacityAt(layer,time);
    if (opacity<=0 && layer.blend!==4 && layer.blend!==6) continue;
    const [x,y,w,h] = rectAt(layer,time);
    const anim = layer.atlas ? m.animations?.[layer.name] : undefined;
    if (layer.atlas && !anim) continue; // Never show a raw atlas on old manifests.
    ctx.save();
    if (layer.scale !== 1) {
      ctx.translate(layer.cx, layer.cy);
      ctx.scale(layer.scale,layer.scale);
      ctx.translate(-layer.cx,-layer.cy);
    }
    if (anim) {
      if (animated) redraw=true;
      const [sx,sy,sw,sh,dx,dy] = frameAt(anim,animated ? now-layer.created : 0);
      drawBlended(ctx,layer.blend,opacity,image,sx,sy,sw,sh,x+dx,y+dy,sw,sh);
    } else {
      drawBlended(ctx,layer.blend,opacity,image,x,y,w,h);
    }
    ctx.restore();
  }
  back?.();
  front?.();
  return redraw;
}
