/** A pointer's picture: rows of red, green, blue, alpha. The hot spot is the pixel that clicks. */
export interface Shape {
  width: number;
  height: number;
  x: number;
  y: number;
  rgba: Uint8ClampedArray<ArrayBuffer>;
}

/** Colour cursor of Windows: blue, green, red, alpha, with the mask (white = see-through) for cursors without alpha. */
export function fromColour(bgra: Uint8Array, mask: Uint8Array): Uint8ClampedArray<ArrayBuffer> {
  const out = new Uint8ClampedArray(bgra.length);
  let alpha = false;
  for (let i = 3; i < bgra.length && !alpha; i += 4) alpha = bgra[i] !== 0;
  for (let i = 0; i < bgra.length; i += 4) {
    out[i] = bgra[i + 2]!;
    out[i + 1] = bgra[i + 1]!;
    out[i + 2] = bgra[i]!;
    out[i + 3] = alpha ? bgra[i + 3]! : mask[i] ? 0 : 255;
  }
  return out;
}

/**
 * Two-colour cursor of Windows, such as the text cursor: the AND mask above the XOR mask. Where both are white the
 * screen is inverted. A picture cannot do that, so draw those pixels black with a white edge, visible on anything.
 */
export function fromMasks(both: Uint8Array, width: number): Uint8ClampedArray<ArrayBuffer> {
  const half = both.length / 2;
  const height = half / 4 / width;
  const out = new Uint8ClampedArray(half);
  const inverted = new Set<number>();
  for (let i = 0; i < half; i += 4) {
    const [and, xor] = [both[i] !== 0, both[half + i] !== 0];
    if (and && !xor) continue;
    out[i + 3] = 255;
    if (and) inverted.add(i / 4);
    else if (xor) out[i] = out[i + 1] = out[i + 2] = 255;
  }
  for (const p of inverted) {
    const [px, py] = [p % width, Math.floor(p / width)];
    for (let y = Math.max(0, py - 1); y <= Math.min(height - 1, py + 1); y++) {
      for (let x = Math.max(0, px - 1); x <= Math.min(width - 1, px + 1); x++) {
        const i = (y * width + x) * 4;
        if (!out[i + 3]) out[i] = out[i + 1] = out[i + 2] = out[i + 3] = 255;
      }
    }
  }
  return out;
}

/** X11 cursor: one long per pixel, alpha in the top byte, colours already multiplied by it. */
export function fromPremultiplied(argb: ArrayLike<number | bigint>): Uint8ClampedArray<ArrayBuffer> {
  const out = new Uint8ClampedArray(argb.length * 4);
  for (let i = 0; i < argb.length; i++) {
    const p = Number(argb[i]) & 0xffffffff;
    const a = p >>> 24;
    if (!a) continue;
    const c = (shift: number) => (((p >>> shift) & 255) * 255) / a;
    out.set([c(16), c(8), c(0), a], i * 4);
  }
  return out;
}
