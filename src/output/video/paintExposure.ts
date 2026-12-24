import type { ExposureRGB } from "../../core/exposure.ts";

const byte = (v: number) => Math.max(0, Math.min(255, Math.trunc(v)));
const diffuse = (v: number) => byte(v*2);
const specular = (v: number) => byte(v*2-256);

/** 0x43B290 packs two vertex colors. On the opaque logical canvas a
 * multiply followed by saturated addition reproduces their channel math.
 * Preserve the caller's DPR transform. No readback or CPU pixel loops. */
export function paintExposure(ctx: CanvasRenderingContext2D, rgb: ExposureRGB) {
  const [r,g,b] = rgb;
  if (r === 128 && g === 128 && b === 128) return;
  ctx.save();
  ctx.globalAlpha = 1;
  if (Math.min(r,g,b) < 128) {
    ctx.globalCompositeOperation = "multiply";
    ctx.fillStyle = "rgb("+rgb.map(diffuse)+")";
    ctx.fillRect(0,0,1280,720);
  }
  if (Math.max(r,g,b) > 128) {
    ctx.globalCompositeOperation = "lighter";
    ctx.fillStyle = "rgb("+rgb.map(specular)+")";
    ctx.fillRect(0,0,1280,720);
  }
  ctx.restore();
}
