// Quality tiers for the cinematic scene effects. The display picks one for the device; a
// program's `quality` can only lower it. A scene that stays slow steps down further.
// `ratio` caps the pixel ratio of a filmed scene, whose bloom and grain hide a coarse picture;
// `drawn` that of a drawn one (`tone="neutral"`), whose lines and hard shadows show every pixel.
export const TIERS = Object.freeze({
  low: Object.freeze({ name: 'low', points: 32768, birds: 1024, ocean: 144, mirror: false, blur: 3, ratio: 1.25, drawn: 1.75, ambientFps: 30, bloomScale: 0.5 }),
  medium: Object.freeze({ name: 'medium', points: 65536, birds: 2048, ocean: 256, mirror: true, blur: 6, ratio: 1.5, drawn: 1.75, ambientFps: 30, bloomScale: 1 }),
  high: Object.freeze({ name: 'high', points: 131072, birds: 4096, ocean: 384, mirror: true, blur: 10, ratio: 2, drawn: 2, ambientFps: 60, bloomScale: 1 }),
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
/**
 * Judges whether a scene keeps up. Call the result once per drawn frame with the time, the gap
 * since the frame before and whether only ambient motion was drawn; it answers true when the
 * last two counted seconds were both slow and the scene should step down. A second counts when
 * drawing never paused in it, and a pause ends the run: a scene that waits for the next change is
 * not slow. Frames drawn for a change are held to 40 a second and frames of ambient motion alone
 * to the tier's own slower pace, each over the time its kind takes up in the second.
 */
export function createPaceWatch(tier) {
  let since = null, busy = 0, busyFrames = 0, idle = 0, idleFrames = 0, slow = 0;
  const begin = now => { since = now; busy = busyFrames = idle = idleFrames = 0; };
  // A kind of frame is judged when it fills enough of the second to tell.
  const under = (time, frames, floor) => time >= 300 && (frames * 1000) / time < floor;
  return (now, gap, ambientOnly) => {
    if (since === null || gap > 250) { begin(now); slow = 0; return false; }
    if (ambientOnly) { idle += gap; idleFrames++; } else { busy += gap; busyFrames++; }
    if (now - since < 1000) return false;
    slow = under(busy, busyFrames, 40) || under(idle, idleFrames, Math.min(40, tier().ambientFps * 0.66)) ? slow + 1 : 0;
    begin(now);
    if (slow < 2) return false;
    slow = 0;
    return true;
  };
}
