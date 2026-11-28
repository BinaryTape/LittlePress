import assert from 'node:assert/strict';
import test from 'node:test';
import { openMicrophone } from '../src/playground/aegis/live/voice/audio.ts';

function provideMicrophone(t, getUserMedia) {
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } });
  t.after(() => { delete navigator.mediaDevices; });
}

test('ending while permission is pending releases a subsequently granted microphone', async (t) => {
  const permission = Promise.withResolvers();
  const stop = t.mock.fn();
  provideMicrophone(t, () => permission.promise);
  const call = new AbortController();
  const opening = openMicrophone(() => {}, call.signal);
  call.abort();
  permission.resolve({ getTracks: () => [{ stop }] });
  await assert.rejects(opening, { name: 'AbortError' });
  assert.equal(stop.mock.callCount(), 1);
});

test('a failed worklet releases the acquired stream and the audio context', async (t) => {
  const stop = t.mock.fn(), close = t.mock.fn(async () => {});
  provideMicrophone(t, async () => ({ getTracks: () => [{ stop }] }));
  class BrokenAudioContext {
    close = close;
    audioWorklet = { async addModule() { throw new Error('worklet unavailable'); } };
  }
  globalThis.AudioContext = BrokenAudioContext;
  t.after(() => { delete globalThis.AudioContext; });
  await assert.rejects(openMicrophone(() => {}, new AbortController().signal), /worklet unavailable/);
  assert.equal(stop.mock.callCount(), 1);
  assert.equal(close.mock.callCount(), 1);
});
