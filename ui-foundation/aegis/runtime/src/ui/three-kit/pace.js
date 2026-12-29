const STEP = 0.8, SLOW = 1 / 28, VERY_SLOW = 1 / 20, FAST = 1 / 52;
/**
 * How much of a scene a device can draw, judged by every second of its frames. Under 28 a second,
 * the ground's reflection and the shadows are first drawn in turns, one a frame: each of them is
 * the whole scene once more. If that is not enough the scene gets less sharp, down to one pixel a
 * CSS pixel, or 0.75 where even that stays under 20. After three seconds above 52 it gets sharper
 * again, which a slow start or a short stall needs. If that proves too slow it steps down once more
 * and stays there.
 */
export function createPace(full) {
  let ratio = full, tooMuch = Infinity, inTurns = false, raised = false, span = 0, frames = 0, quick = 0;
  return {
    /** Pixels the scene has for a CSS pixel. */
    get ratio() { return ratio; }, get inTurns() { return inTurns; },
    /** The screen's own pixel ratio, which a scene that keeps up has too. */
    set full(next) { ratio = ratio === full ? next : Math.min(ratio, next); full = next; },
    /** Counts one frame of `seconds`; true when `ratio` changed. */
    frame(seconds) {
      span += seconds; frames++; if (span < 1) return false;
      const each = span / frames, before = ratio, least = Math.min(full, each > VERY_SLOW ? 0.75 : 1); span = frames = 0; quick = each < FAST ? quick + 1 : 0;
      if (each > SLOW && !inTurns) inTurns = true;
      else if (each > SLOW && ratio > least) { if (raised) tooMuch = ratio; ratio = Math.max(least, ratio * (each > VERY_SLOW ? STEP * STEP : STEP)); }
      else if (quick > 2) { quick = 0; const next = Math.min(full, ratio / STEP); if (next > ratio && next < tooMuch - 0.01) { ratio = next; raised = true; } }
      return ratio !== before;
    },
  };
}
