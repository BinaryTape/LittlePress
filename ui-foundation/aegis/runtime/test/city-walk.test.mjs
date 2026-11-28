import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import {parseAegisFrame} from '@littlepress/ui-foundation-contracts/aegis-runtime';

// A below-minimum text size retired the real runtime before its first frame.
// Validate actual guest output across locale, resize and Host-confirmed state.
test('city walk emits valid frames before and after narrow resize and itinerary confirmation', async () => {
  const source = fs.readFileSync(new URL('../examples/city-walk.js', import.meta.url), 'utf8');
  const seed = JSON.parse(fs.readFileSync(new URL('../examples/city-walk-state.json', import.meta.url), 'utf8'));
  for (const locale of ['en', 'zh-CN']) {
    let onState, onInput;
    const frames = [];
    const lp = {
      ready: async () => ({state: structuredClone(seed), environment: {locale}}),
      onState(callback) { onState = callback; },
      onInput(callback) { onInput = callback; },
      present(frame) { frames.push(parseAegisFrame(JSON.parse(JSON.stringify(frame)))); },
    };
    await vm.runInNewContext(source, {lp});
    assert.equal(frames.length, 1);
    await onInput({type: 'resize', width: 280, height: 132});
    onState({revision: 1, inputs: {...seed.inputs, itinerary: [{placeId: 'garden', period: 'afternoon'}]}});
    assert.equal(frames.at(-1).state_revision, 1);
    assert.ok(frames.at(-1).summary.includes(locale === 'en' ? 'Planned stops: 1' : '已加入: 1'));
  }
});
