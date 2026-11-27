// Seeded numbers: the same point of the same layout always lands in the same place.
export function hash(i, k) {
  let x = (Math.imul(i | 0, 374761393) + Math.imul(k | 0, 668265263)) | 0;
  x = Math.imul(x ^ (x >>> 13), 1274126177);
  x ^= x >>> 16;
  return (x >>> 0) / 4294967296;
}
export const gauss = (i, k) => Math.sqrt(-2 * Math.log(Math.max(1e-7, hash(i, k)))) * Math.cos(6.2831853 * hash(i, k + 1));
export const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
export const smooth = t => t * t * (3 - 2 * t);
export const EASE = Object.freeze({
  linear: t => t,
  ease: t => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
  'ease-in': t => t * t * t,
  'ease-out': t => 1 - Math.pow(1 - t, 3),
  spring: t => 1 - Math.exp(-6 * t) * Math.cos(9 * t),
});
