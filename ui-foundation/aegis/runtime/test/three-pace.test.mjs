import assert from 'node:assert/strict';
import test from 'node:test';
import { createPace } from '../src/ui/three-kit/pace.js';

/** Draws for `seconds` at `rate(ratio, inTurns)` frames a second and returns every ratio it passed. */
function draw(pace, seconds, rate) {
  const seen = [pace.ratio];
  for (let time = 0; time < seconds;) { const step = 1 / rate(pace.ratio, pace.inTurns); time += step; if (pace.frame(step)) seen.push(pace.ratio); }
  return seen;
}

test('a device that keeps up draws everything at the sharpness of its screen', () => {
  const pace = createPace(2); assert.deepEqual(draw(pace, 20, () => 40), [2]); assert.equal(pace.inTurns, false);
});

test('a slow device first draws reflection and shadows in turns, and stays sharp if that is enough', () => {
  const pace = createPace(2); assert.deepEqual(draw(pace, 20, (ratio, inTurns) => (inTurns ? 34 : 24)), [2]); assert.equal(pace.inTurns, true);
});

test('a slower one gets less sharp, but keeps a pixel a CSS pixel above 20 frames a second', () => {
  const pace = createPace(2), seen = draw(pace, 20, () => 24); assert.equal(seen.at(-1), 1); assert.ok(Math.abs(seen[1] - 1.6) < 1e-9);
  assert.equal(draw(createPace(2), 20, () => 10).at(-1), 0.75); assert.deepEqual(draw(createPace(0.6), 20, () => 10), [0.6]);
});

test('it gets sharp again after a slow start', () => {
  const pace = createPace(2); draw(pace, 6, () => 12); assert.equal(pace.ratio, 0.75);
  assert.equal(draw(pace, 30, () => 60).at(-1), 2);
});

test('it does not go back and forth between two steps', () => {
  const pace = createPace(2), seen = draw(pace, 120, ratio => (ratio > 1.5 ? 25 : 60)); assert.ok(seen.length <= 5 && seen.at(-1) < 1.5, seen.join(' '));
});

test('a stage that changes its size keeps the screen as its limit', () => {
  const pace = createPace(2); pace.full = 1.5; assert.equal(pace.ratio, 1.5); draw(pace, 3.2, () => 24); const low = pace.ratio; assert.ok(low < 1.5); pace.full = 2; assert.equal(pace.ratio, low);
});
