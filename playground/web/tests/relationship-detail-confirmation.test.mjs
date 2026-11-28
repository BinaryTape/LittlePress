import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CityWalkConfirmation } from '../src/playground/aegis/cityWalkConfirmation.ts';

const device = { id: 'device-A', label: 'Device A' };

function host() {
  let visible = null;
  let selected = device.id;
  let revision = 0;
  const opened = [];
  const confirmation = new CityWalkConfirmation({
    currentSelection: () => selected,
    currentRevision: () => revision,
    show: value => { visible = value; },
    opened: value => opened.push(value),
  });
  return { confirmation, opened, get visible() { return visible; }, select: value => { selected = value; revision++; } };
}

test('a second valid detail request is rejected while the first confirmation remains pending', async () => {
  const state = host();
  const firstSignal = new AbortController();
  const secondSignal = new AbortController();
  const first = state.confirmation.request(device, firstSignal.signal);
  const second = state.confirmation.request(device, secondSignal.signal);
  const secondOutcome = await Promise.race([
    second,
    new Promise(resolve => setTimeout(() => resolve('still_pending'), 50)),
  ]);
  assert.deepEqual(secondOutcome, { status: 'rejected', code: 'details_pending' });
  assert.deepEqual(state.visible, device);
  state.confirmation.finish(true);
  assert.deepEqual(await first, { status: 'succeeded', value: null });
  assert.deepEqual(state.opened, [device]);
});

test('an old signal cannot clear a later dialog, and cleanup settles the current request', async () => {
  const state = host();
  const oldSignal = new AbortController();
  const old = state.confirmation.request(device, oldSignal.signal);
  state.confirmation.finish(false);
  assert.deepEqual(await old, { status: 'cancelled' });

  const newSignal = new AbortController();
  const current = state.confirmation.request(device, newSignal.signal);
  oldSignal.abort();
  assert.deepEqual(state.visible, device);
  state.confirmation.cancel();
  assert.deepEqual(await current, { status: 'cancelled' });
  assert.equal(state.visible, null);
  assert.deepEqual(state.opened, []);
});

test('retry aborts the owning request and a late old abort cannot clear the next dialog', async () => {
  const state = host();
  const oldSignal = new AbortController();
  const old = state.confirmation.request(device, oldSignal.signal);
  const duplicate = await state.confirmation.request(device, new AbortController().signal);
  assert.deepEqual(duplicate, { status: 'rejected', code: 'details_pending' });
  oldSignal.abort();
  assert.deepEqual(await old, { status: 'cancelled' });
  assert.equal(state.visible, null);

  const current = state.confirmation.request(device, new AbortController().signal);
  oldSignal.abort();
  assert.deepEqual(state.visible, device);
  state.confirmation.cancel();
  assert.deepEqual(await current, { status: 'cancelled' });
});

test('selection changes and an already aborted signal cannot open details', async () => {
  const state = host();
  const signal = new AbortController();
  const pending = state.confirmation.request(device, signal.signal);
  state.select('device-B');
  state.confirmation.finish(true);
  assert.deepEqual(await pending, { status: 'cancelled' });
  assert.deepEqual(state.opened, []);

  const aborted = new AbortController();
  aborted.abort();
  state.select(device.id);
  assert.deepEqual(await state.confirmation.request(device, aborted.signal), { status: 'cancelled' });
  assert.equal(state.visible, null);
});

test('planning commits the chosen period once; cancellation and stale selection never write', async () => {
  const { CityWalkState } = await import('../src/playground/aegis/cityWalkState.ts');
  const { readFile } = await import('node:fs/promises');
  const seed = JSON.parse(await readFile(new URL('../../../ui-foundation/aegis/runtime/examples/city-walk-state.json', import.meta.url), 'utf8'));
  const store = new CityWalkState();
  store.installInitial(seed);
  const place = store.getPlaces()[0];
  const confirmation = new CityWalkConfirmation({ currentRevision: () => store.getSnapshot().revision, currentSelection: () => store.getSnapshot().inputs.selectedPlaceId, show() {}, opened: (place, period) => store.plan(place.id, period) });
  let result = confirmation.request(place, new AbortController().signal);
  confirmation.finish(false, 'afternoon');
  assert.deepEqual(await result, { status: 'cancelled' });
  assert.deepEqual(store.getItinerary(), []);
  result = confirmation.request(place, new AbortController().signal);
  confirmation.finish(true, 'afternoon');
  assert.equal((await result).status, 'succeeded');
  assert.deepEqual(store.getItinerary(), [{ placeId: 'coffee', period: 'afternoon' }]);
  result = confirmation.request(place, new AbortController().signal);
  confirmation.finish(true, 'morning');
  await result;
  assert.deepEqual(store.getItinerary(), [{ placeId: 'coffee', period: 'morning' }]);
  const revision = store.getSnapshot().revision;
  result = confirmation.request(place, new AbortController().signal);
  store.select('garden');
  confirmation.finish(true);
  assert.equal((await result).status, 'cancelled');
  assert.throws(() => store.commitOutput('selectedPlaceId', 'coffee', revision), /output_rejected/);
  assert.deepEqual(store.getItinerary(), [{ placeId: 'coffee', period: 'morning' }]);
  store.installInitial(seed);
  assert.equal(store.getSnapshot().inputs.selectedPlaceId, 'garden');
  assert.equal(store.getItinerary().length, 1);
  store.select(place.id);
  result = confirmation.request(place, new AbortController().signal);
  store.select("garden");
  store.select(place.id);
  confirmation.finish(true, "afternoon");
  assert.equal((await result).status, "cancelled");
  assert.deepEqual(store.getItinerary(), [{ placeId: "coffee", period: "morning" }]);
});
