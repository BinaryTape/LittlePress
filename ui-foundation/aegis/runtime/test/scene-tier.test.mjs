import assert from 'node:assert/strict';
import test from 'node:test';
import { createPaceWatch, TIERS } from '../src/ui/scene/tier.js';

/** Feeds a watch frames `step` ms apart for `seconds` and reports whether it asked to step down. */
function draw(watch, { step, seconds, ambientOnly = false, from = 1000 }) {
  let asked = false;
  for (let now = from; now <= from + seconds * 1000; now += step) asked = watch(now, step, ambientOnly) || asked;
  return asked;
}

test('ambient motion drawn at the tier pace of a phone is not judged slow', () => {
  assert.equal(TIERS.low.ambientFps, 30);
  assert.equal(draw(createPaceWatch(() => TIERS.low), { step: 1000 / 30, seconds: 12, ambientOnly: true }), false);
});

test('ambient motion well below the tier pace steps down', () => {
  assert.equal(draw(createPaceWatch(() => TIERS.low), { step: 1000 / 15, seconds: 4, ambientOnly: true }), true);
});

test('animation below 40 fps for two seconds steps down, at 60 fps it does not', () => {
  assert.equal(draw(createPaceWatch(() => TIERS.low), { step: 1000 / 30, seconds: 4 }), true);
  assert.equal(draw(createPaceWatch(() => TIERS.low), { step: 1000 / 60, seconds: 12 }), false);
  assert.equal(draw(createPaceWatch(() => TIERS.high), { step: 1000 / 30, seconds: 4, ambientOnly: true }), true, 'a desktop draws ambient motion at full pace');
});

test('frames with pauses between them are not slowness', () => {
  const watch = createPaceWatch(() => TIERS.low);
  let asked = false;
  for (let now = 1000; now < 60000; now += 3000) asked = watch(now, 3000, false) || asked;
  assert.equal(asked, false);
  // Short bursts at full pace with a pause before each: still nothing to step down for.
  for (let burst = 0; burst < 8; burst++) asked = draw(watch, { step: 1000 / 60, seconds: 1.5, from: 100000 + burst * 5000 }) || asked;
  assert.equal(asked, false);
});

test('one slow second is forgiven by a good one', () => {
  const watch = createPaceWatch(() => TIERS.low);
  let now = 1000, asked = false;
  const run = (step, ms) => { for (const end = now + ms; now < end; now += step) asked = watch(now, step, false) || asked; };
  for (let i = 0; i < 6; i++) { run(1000 / 30, 1200); run(1000 / 60, 1200); }
  assert.equal(asked, false);
});

test('a drawn scene is given at least the pixel ratio of a filmed one, within the scene limit', () => {
  for (const tier of Object.values(TIERS)) assert.ok(tier.drawn >= tier.ratio && tier.drawn <= 2, tier.name);
});

test('slow seconds on either side of a pause are not two in a row', () => {
  const watch = createPaceWatch(() => TIERS.low), step = 1000 / 30;
  let asked = false;
  for (const from of [1000, 61_000]) for (let frame = 0; frame * step < 1200; frame++) asked = watch(from + frame * step, frame ? step : 60_000, false) || asked;
  assert.equal(asked, false);
});

test('a slow animation is judged by its own frames, whatever ambient frames fall between them', () => {
  const watch = createPaceWatch(() => TIERS.low), step = 1000 / 24;
  let asked = false;
  for (let frame = 0; frame * step < 8000; frame++) asked = watch(1000 + frame * step, step, frame % 24 === 12) || asked;
  assert.equal(asked, true);
});
