import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { FORMULAS, regressions } from '../scripts/gate.mjs';

const baseline = JSON.parse(fs.readFileSync(new URL('../gate/baseline.json', import.meta.url), 'utf8'));
const tolerance = baseline.tolerance;
const clean = { missing: [], clipped: false, misplacedScripts: [], overshootEm: {} };
const measured = (numbers) => ({ status: 'ok', code: '', pass: false, katexWithin1px: 0.95, oursWithin1px: 0.96, farthestPx: 3,
  baselinePx: -0.5, widthDelta: -0.073, ...clean, ...numbers });
const knownDiff = { status: 'known-diff', katexWithin1px: 0.95, oursWithin1px: 0.96, farthestPx: 3, baselinePx: -0.5, widthDeltaEm: -0.073, reason: 'r' };

test('every formula is pinned once, and every known difference says why', () => {
  assert.deepEqual(Object.keys(baseline.formulas).sort(), FORMULAS.map((formula) => formula.id).sort());
  assert.equal(FORMULAS.filter((formula) => formula.set === 'prototype').length, 15);
  assert.equal(FORMULAS.filter((formula) => formula.set === 'fresh').length, 25);
  for (const [id, entry] of Object.entries(baseline.formulas)) {
    if (entry.status === 'known-diff' || entry.status === 'degraded') assert.ok(entry.reason, id);
  }
});

test('a known difference may move within the noise allowance, not beyond it', () => {
  assert.deepEqual(regressions(measured({ katexWithin1px: 0.949, farthestPx: 3.5 }), knownDiff, tolerance), []);
  assert.equal(regressions(measured({ katexWithin1px: 0.94 }), knownDiff, tolerance).length, 1);
  assert.equal(regressions(measured({ farthestPx: 4 }), knownDiff, tolerance).length, 1);
  assert.equal(regressions(measured({ widthDelta: -0.08 }), knownDiff, tolerance).length, 1);
});

test('pass stays pass, degraded stays degraded, and misreading fails whatever is pinned', () => {
  assert.deepEqual(regressions(measured({ pass: true }), { status: 'pass' }, tolerance), []);
  assert.equal(regressions(measured({}), { status: 'pass' }, tolerance).length, 1);
  const degraded = { status: 'degraded', code: 'INDEXED_ROOT' };
  assert.deepEqual(regressions({ status: 'unsupported', code: 'INDEXED_ROOT' }, degraded, tolerance), []);
  assert.equal(regressions(measured({ pass: true }), degraded, tolerance).length, 1);
  for (const misread of [{ missing: ['U+69'] }, { clipped: true }, { misplacedScripts: ['U+32'] }]) {
    assert.equal(regressions(measured({ pass: true, ...misread }), { status: 'pass' }, tolerance).length, 1);
    assert.equal(regressions(measured(misread), knownDiff, tolerance).length, 1);
  }
});
