// Timers and animation frames inside QuickJS. The realm has no clock of its own: the
// fixed display reports the time with each frame message and this module runs what is due.
import { UI_LIMITS } from '../catalog.js';

let now = 0, nextTimer = 1;
const timers = new Map();
let frames = new Map();
/** Callbacks registered with `useFrame`; they receive `(deltaSeconds, elapsedSeconds)`. */
export const frameCallbacks = new Set();

function addTimer(callback, delay, repeat, args) {
  if (typeof callback !== 'function') throw new TypeError('A timer needs a function.');
  if (timers.size >= UI_LIMITS.timers) throw new Error(`Too many timers are pending (limit ${UI_LIMITS.timers}). Clear timers you no longer need.`);
  const id = nextTimer++;
  delay = Math.max(repeat ? 4 : 0, Number(delay) || 0);
  timers.set(id, { callback, due: now + delay, interval: repeat ? delay : 0, args });
  return id;
}
export const clock = {
  now: () => now,
  setTimeout: (callback, delay, ...args) => addTimer(callback, delay, false, args),
  setInterval: (callback, delay, ...args) => addTimer(callback, delay, true, args),
  clearTimeout: id => { timers.delete(id); },
  requestAnimationFrame(callback) {
    if (typeof callback !== 'function') throw new TypeError('requestAnimationFrame needs a function.');
    const id = nextTimer++;
    frames.set(id, callback);
    return id;
  },
  cancelAnimationFrame: id => { frames.delete(id); },
};

/** Advances the clock, then runs due timers and the frame callbacks registered before this call. */
export function advance(time, animate) {
  const previous = now;
  if (time > now) now = time;
  let rounds = 0;
  for (;;) {
    let next = null, nextId = 0;
    for (const [id, timer] of timers) if (timer.due <= now && (!next || timer.due < next.due)) { next = timer; nextId = id; }
    if (!next || ++rounds > UI_LIMITS.timer_turns) break;
    // A late interval skips the runs it missed instead of firing them back to back.
    if (next.interval) next.due = next.due + next.interval <= now ? now + next.interval : next.due + next.interval; else timers.delete(nextId);
    next.callback(...next.args);
  }
  if (!animate) return;
  const delta = Math.min(0.25, Math.max(0, (now - previous) / 1000));
  const current = frames;
  frames = new Map();
  for (const callback of current.values()) callback(now);
  for (const callback of [...frameCallbacks]) callback(delta, now / 1000);
}

/** What the display should schedule next: a frame, a wake-up after `timer` ms, or nothing. */
export function wants() {
  let timer = -1;
  for (const entry of timers.values()) { const wait = Math.max(0, entry.due - now); if (timer < 0 || wait < timer) timer = wait; }
  return { frame: frames.size > 0 || frameCallbacks.size > 0, timer };
}
