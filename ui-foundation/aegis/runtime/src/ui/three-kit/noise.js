// One small tileable noise texture feeds every material of the kit. r: broad patches, g: fine grain,
// b: distance to the nearest cell border (cracks), a: a second broad pattern (puddles, wear).
import { DataTexture, LinearFilter, LinearMipmapLinearFilter, RepeatWrapping, RGBAFormat } from 'three';

export function random(seed = 1) {
  let s = (seed * 2654435761) >>> 0 || 1;
  return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
}
function lattice(period, seed) {
  const next = random(seed), values = new Float32Array(period * period);
  for (let i = 0; i < values.length; i++) values[i] = next();
  return (x, y) => {
    const xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi, u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy);
    const x0 = ((xi % period) + period) % period, x1 = (x0 + 1) % period, y0 = (((yi % period) + period) % period) * period, y1 = (y0 + period) % (period * period);
    const a = values[y0 + x0], b = values[y0 + x1], c = values[y1 + x0], d = values[y1 + x1];
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  };
}
function fractal(period, octaves, seed) {
  const layers = Array.from({ length: octaves }, (_, i) => lattice(period << i, seed + i * 17));
  return (x, y) => { let sum = 0, weight = 0.5, total = 0; for (let i = 0; i < octaves; i++) { sum += layers[i](x * (period << i), y * (period << i)) * weight; total += weight; weight *= 0.5; } return sum / total; };
}
let shared = null;
export function noiseTexture(size = 512) {
  if (shared) return shared;
  const broad = fractal(4, 6, 3), fine = fractal(48, 3, 71), other = fractal(5, 5, 137), cells = 14, next = random(9);
  const points = Array.from({ length: cells * cells }, () => [next(), next()]);
  const data = new Uint8Array(size * size * 4), stretch = value => Math.max(0, Math.min(255, ((value - 0.5) * 1.9 + 0.5) * 255));
  for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) {
    const x = i / size, y = j / size, cx = x * cells, cy = y * cells, gx = Math.floor(cx), gy = Math.floor(cy);
    let one = 9, two = 9;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const p = points[((gy + dy + cells) % cells) * cells + ((gx + dx + cells) % cells)], d = Math.hypot(gx + dx + p[0] - cx, gy + dy + p[1] - cy);
      if (d < one) { two = one; one = d; } else if (d < two) two = d;
    }
    const at = (j * size + i) * 4;
    data[at] = stretch(broad(x, y)); data[at + 1] = stretch(fine(x, y)); data[at + 2] = Math.min(255, (two - one) * 400); data[at + 3] = stretch(other(x, y));
  }
  shared = new DataTexture(data, size, size, RGBAFormat);
  Object.assign(shared, { wrapS: RepeatWrapping, wrapT: RepeatWrapping, magFilter: LinearFilter, minFilter: LinearMipmapLinearFilter, generateMipmaps: true, anisotropy: 8, needsUpdate: true });
  return shared;
}
