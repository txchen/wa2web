/** LSCR pattern transitions. Codes 128..255 select f0000..f0127.
 * Bit 8 inverts the mask's alpha, not the image coordinates.
 */
export function maskName(code:number) {
  if (code<128 || !(code&128)) return null;
  const index=(code&255)-128;
  // Scene 2001 multiplies the RGB plate. Pattern wipes sample its alpha.
  return index===40 ? "f0040_mask" : "f"+String(index).padStart(4,"0");
}
