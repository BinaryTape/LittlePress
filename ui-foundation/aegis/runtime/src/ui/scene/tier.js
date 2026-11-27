// Quality tiers for the cinematic scene effects. The display picks one for the device; a
// program's `quality` can only lower it. A scene that stays slow steps down further.
export const TIERS = Object.freeze({
  low: Object.freeze({ name: 'low', points: 32768, birds: 1024, ocean: 144, mirror: false, blur: 3, ratio: 1.25, ambientFps: 30, bloomScale: 0.5 }),
  medium: Object.freeze({ name: 'medium', points: 65536, birds: 2048, ocean: 256, mirror: true, blur: 6, ratio: 1.5, ambientFps: 30, bloomScale: 1 }),
  high: Object.freeze({ name: 'high', points: 131072, birds: 4096, ocean: 384, mirror: true, blur: 10, ratio: 2, ambientFps: 60, bloomScale: 1 }),
});
const ORDER = ['low', 'medium', 'high'];
export function autoTier() {
  const coarse = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
  const memory = navigator.deviceMemory || 4, cores = navigator.hardwareConcurrency || 4;
  // Phones start low: several scenes may share one GPU in a scrolling list. A program cannot raise it.
  if (coarse) return 'low';
  return cores >= 8 ? 'high' : 'medium';
}
export function pickTier(requested, auto = autoTier()) {
  if (!requested || requested === 'auto' || !TIERS[requested]) return TIERS[auto];
  return TIERS[ORDER[Math.min(ORDER.indexOf(auto), ORDER.indexOf(requested))]];
}
export const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
