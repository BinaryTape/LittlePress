import test from 'node:test';
import assert from 'node:assert/strict';
import { createDeepSeekVoiceWithDeps, createUtteranceDetector, wavFromPcm } from '../src/playground/aegis/live/voice/deepseek.ts';

const chunk = (amplitude) => new Int16Array(640).fill(amplitude);
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
async function settle(times = 10) { for (let index = 0; index < times; index++) await tick(); }

test('an utterance starts with a little of what came before and ends after the quiet', () => {
  const detector = createUtteranceDetector({ startChunks: 2, endChunks: 3, preRollChunks: 2, minSpeechChunks: 2 });
  for (let index = 0; index < 5; index++) assert.equal(detector.push(chunk(10)), null);
  assert.equal(detector.push(chunk(8000)), null);
  assert.equal(detector.push(chunk(8000)), null);
  assert.equal(detector.push(chunk(8000)), null);
  assert.equal(detector.push(chunk(10)), null);
  assert.equal(detector.push(chunk(10)), null);
  const utterance = detector.push(chunk(10));
  // Two quiet chunks of lead-in, three of voice, three of trailing quiet.
  assert.equal(utterance.length, 640 * 8);
  assert.equal(utterance[0], 10);
  assert.equal(utterance[1279], 10);
  assert.equal(utterance[1280], 8000);
});

test('a short noise is not an utterance', () => {
  const detector = createUtteranceDetector({ startChunks: 2, endChunks: 3, minSpeechChunks: 4 });
  detector.push(chunk(8000));
  detector.push(chunk(8000));
  for (let index = 0; index < 3; index++) assert.equal(detector.push(chunk(10)), null);
});

test('the WAV header describes 16 kHz mono 16-bit audio', () => {
  const wav = wavFromPcm(new Int16Array([1, -1]), 16000);
  const view = new DataView(wav.buffer);
  assert.equal(new TextDecoder().decode(wav.subarray(0, 4)), 'RIFF');
  assert.equal(new TextDecoder().decode(wav.subarray(8, 12)), 'WAVE');
  assert.equal(view.getUint16(22, true), 1);
  assert.equal(view.getUint32(24, true), 16000);
  assert.equal(view.getUint16(34, true), 16);
  assert.equal(view.getUint32(40, true), 4);
  assert.equal(wav.length, 48);
});

function harness(replies) {
  const states = [], transcripts = [], toolCalls = [], requests = [], played = [];
  let onChunk = null, idle = null, micStopped = false;
  const speechBody = (bytes) => ({ getReader() { let sent = false; return { async read() { if (sent) return { done: true }; sent = true; return { done: false, value: bytes }; } }; } });
  const deps = {
    async openMicrophone(callback) { onChunk = callback; return { level: () => 0.5, stop() { micStopped = true; } }; },
    openPlayer(rate, onIdle) {
      assert.equal(rate, 24000);
      idle = onIdle;
      return { enqueue(pcm) { played.push(...pcm); }, flush() {}, get playing() { return false; }, level: () => 0, close() {} };
    },
    async fetch(url, init) {
      const path = url.slice(url.lastIndexOf('/'));
      requests.push({ url, path, auth: init.headers['X-Aegis-Call-Ticket'], body: typeof init.body === 'string' ? JSON.parse(init.body) : init.body });
      if (path === '/hear') return { ok: true, json: async () => ({ text: '画一个单摆' }) };
      if (path === '/reply') return { ok: true, json: async () => replies.shift() ?? { say: '', calls: [] } };
      if (path === '/speech') return { ok: true, body: speechBody(new Uint8Array([1, 0, 2])) };
      throw new Error(`unexpected ${url}`);
    },
    detector: { push: (pcm) => (pcm[0] === 1 ? pcm : null), reset() {} },
  };
  let session;
  session = createDeepSeekVoiceWithDeps({
    fetchToken: async (provider) => ({ provider, token: 'ticket', model: 'stella', expires_at: '', endpoint: '/api/aegis/live/deepseek' }),
    callbacks: {
      onState: (state, detail) => states.push(detail ? [state, detail] : state),
      onToolCall: (call) => toolCalls.push(call),
      onTranscript: (role, text, final) => transcripts.push([role, text, final]),
    },
  }, deps);
  return { session, states, transcripts, toolCalls, requests, played, speak: (pcm) => onChunk(pcm), idle: () => idle(), micStopped: () => micStopped };
}

test('a spoken request goes to the agent, then the desk says a short line', async () => {
  const run = harness([
    { say: '', calls: [{ id: 'c1', name: 'ask_agent', args: { request: '画一个单摆' } }] },
    { say: '好的，请稍等。', calls: [] },
  ]);
  await run.session.start();
  assert.deepEqual(run.states, ['connecting', 'listening']);
  run.speak(new Int16Array([1, 1, 1]));
  await settle();
  assert.deepEqual(run.transcripts, [['user', '画一个单摆', true]]);
  // The call carries the words of the turn that produced it.
  assert.deepEqual(run.toolCalls, [{ id: 'c1', name: 'ask_agent', args: { request: '画一个单摆' }, transcript: '画一个单摆' }]);
  // While the tool is open the microphone is not listened to.
  run.speak(new Int16Array([1]));
  await settle();
  assert.equal(run.requests.filter((item) => item.path === '/hear').length, 1);

  run.session.respondTool('c1', { status: 'started', job_id: 'j1' });
  await settle();
  const replies = run.requests.filter((item) => item.path === '/reply');
  assert.deepEqual(replies.map((item) => item.body), [{ user: '画一个单摆' }, { results: [{ id: 'c1', output: { status: 'started', job_id: 'j1' } }] }]);
  assert.deepEqual(run.transcripts.at(-1), ['assistant', '好的，请稍等。', true]);
  assert.deepEqual(run.requests.at(-1).body, { text: '好的，请稍等。' });
  assert.ok(run.requests.every((item) => item.auth === 'ticket'));
  // The odd last byte waits for its pair; one whole sample was played.
  assert.deepEqual(run.played, [1]);
  assert.equal(run.states.at(-1), 'listening');
});

test('a notice waits for quiet and is answered without listening', async () => {
  const run = harness([{ say: '右边是单摆。', calls: [] }]);
  await run.session.start();
  run.session.say('[UI] Pendulum ready');
  await settle();
  assert.deepEqual(run.requests.find((item) => item.path === '/reply').body, { notice: '[UI] Pendulum ready' });
  assert.deepEqual(run.transcripts, [['assistant', '右边是单摆。', true]]);
});

test('stopping releases the microphone', async () => {
  const run = harness([]);
  await run.session.start();
  run.session.stop();
  assert.equal(run.states.at(-1), 'closed');
  assert.ok(run.micStopped());
});

test('a failed request keeps the call and listens again', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const states = [];
  let onChunk;
  const session = createDeepSeekVoiceWithDeps({
    fetchToken: async () => ({ provider: 'deepseek', token: 't', model: 'stella', expires_at: '', endpoint: '/x' }),
    callbacks: { onState: (state, detail) => states.push(detail ? [state, detail] : state), onToolCall() {} },
  }, {
    async openMicrophone(callback) { onChunk = callback; return { level: () => 0, stop() {} }; },
    openPlayer: () => ({ enqueue() {}, flush() {}, playing: false, level: () => 0, close() {} }),
    fetch: async () => ({ ok: false, status: 502, json: async () => ({ detail: 'DeepSeek speech recognition could not be reached' }) }),
    detector: { push: (pcm) => pcm, reset() {} },
  });
  await session.start();
  onChunk(new Int16Array([5]));
  await settle();
  assert.deepEqual(states, ['connecting', 'listening', 'speaking', 'listening']);
});

test('a call past its time ends with the service message', async () => {
  const states = [];
  let onChunk;
  const session = createDeepSeekVoiceWithDeps({
    fetchToken: async () => ({ provider: 'deepseek', token: 't', model: 'stella', expires_at: '', endpoint: '/x' }),
    callbacks: { onState: (state, detail) => states.push(detail ? [state, detail] : state), onToolCall() {} },
  }, {
    async openMicrophone(callback) { onChunk = callback; return { level: () => 0, stop() {} }; },
    openPlayer: () => ({ enqueue() {}, flush() {}, playing: false, level: () => 0, close() {} }),
    fetch: async () => ({ ok: false, status: 429, json: async () => ({ detail: { code: 'call_too_long', message: 'This voice call has reached its time limit; start a new one.' } }) }),
    detector: { push: (pcm) => pcm, reset() {} },
  });
  await session.start();
  onChunk(new Int16Array([5]));
  await settle();
  assert.deepEqual(states.at(-1), ['error', 'This voice call has reached its time limit; start a new one.']);
});

function restartHarness(onRequest) {
  const states = [], players = [];
  let onChunk;
  const session = createDeepSeekVoiceWithDeps({
    fetchToken: async () => ({ provider: 'deepseek', token: 't', model: 'stella', expires_at: '', endpoint: '/x' }),
    callbacks: { onState: (state, detail) => states.push(detail ? [state, detail] : state), onToolCall() {} },
  }, {
    async openMicrophone(callback) { onChunk = callback; return { level: () => 0, stop() {} }; },
    openPlayer() {
      const played = [];
      players.push(played);
      return { enqueue(pcm) { played.push(...pcm); }, flush() {}, playing: false, level: () => 0, close() {} };
    },
    fetch: async (url) => onRequest(url.slice(url.lastIndexOf('/'))),
    detector: { push: (pcm) => pcm, reset() {} },
  });
  return { session, states, players, speak: (pcm) => onChunk(pcm) };
}

test('speech still arriving for a call that was hung up does not play in the next call', async () => {
  let release;
  const late = new Promise((resolve) => { release = resolve; });
  const run = restartHarness((path) => {
    if (path === '/hear') return { ok: true, json: async () => ({ text: 'hi' }) };
    if (path === '/reply') return { ok: true, json: async () => ({ say: 'hello', calls: [] }) };
    let sent = false;
    return { ok: true, body: { getReader: () => ({ read: async () => { await late; if (sent) return { done: true }; sent = true; return { done: false, value: new Uint8Array([7, 0]) }; } }) } };
  });
  await run.session.start();
  run.speak(new Int16Array([5]));
  await settle();
  run.session.stop();
  await run.session.start();
  release();
  await settle();
  assert.equal(run.players.length, 2);
  assert.deepEqual(run.players[1], []);
  assert.equal(run.states.at(-1), 'listening');
});

test('a refusal for a call that was hung up does not end the next call', async () => {
  let release;
  const late = new Promise((resolve) => { release = resolve; });
  const run = restartHarness(async (path) => {
    if (path === '/hear') { await late; return { ok: false, status: 403, json: async () => ({ detail: 'ask for a voice token first' }) }; }
    throw new Error(`unexpected ${path}`);
  });
  await run.session.start();
  run.speak(new Int16Array([5]));
  await settle();
  run.session.stop();
  await run.session.start();
  release();
  await settle();
  assert.equal(run.states.at(-1), 'listening');
  assert.ok(!run.states.some((state) => Array.isArray(state) && state[0] === 'error'));
});

test('quiet speech through a noise-suppressed microphone still counts, steady hiss does not', () => {
  const detector = createUtteranceDetector();
  const hiss = () => new Int16Array(640).map((_, index) => (index % 2 ? 60 : -60));
  for (let index = 0; index < 200; index++) assert.equal(detector.push(hiss()), null);
  // About 0.01 RMS: where a laptop microphone puts quiet speech.
  for (let index = 0; index < 20; index++) assert.equal(detector.push(chunk(index % 2 ? 330 : -330)), null);
  let utterance = null;
  for (let index = 0; index < 20 && !utterance; index++) utterance = detector.push(hiss());
  assert.ok(utterance, 'the quiet utterance was found');
});

function connectingHarness() {
  const states = [], requests = [];
  const tickets = [];
  let opened = 0;
  const session = createDeepSeekVoiceWithDeps({
    // Each call's ticket arrives when the test lets it.
    fetchToken: () => new Promise((resolve) => tickets.push((token) => resolve({ provider: 'deepseek', token, model: 'stella', expires_at: '', endpoint: '/x' }))),
    callbacks: { onState: (state, detail) => states.push(detail ? [state, detail] : state), onToolCall() {}, onTranscript() {} },
  }, {
    async openMicrophone() { opened++; return { level: () => 0, stop() {} }; },
    openPlayer: () => ({ enqueue() {}, flush() {}, playing: false, level: () => 0, close() {} }),
    fetch: async (url, init) => {
      requests.push({ path: url.slice(url.lastIndexOf('/')), ticket: init.headers['X-Aegis-Call-Ticket'], body: JSON.parse(init.body) });
      if (url.endsWith('/reply')) return { ok: true, json: async () => ({ say: '', calls: [] }) };
      throw new Error(`unexpected ${url}`);
    },
    detector: { push: () => null, reset() {} },
  });
  return { session, states, requests, ticket: (token) => tickets.shift()(token), opened: () => opened };
}

test('a notice that comes while the call connects waits and is answered with this call\'s ticket', async () => {
  const run = connectingHarness();
  // A first call, hung up, leaves its ticket behind.
  const first = run.session.start();
  run.ticket('old');
  await first;
  run.session.stop();

  const second = run.session.start();
  run.session.say('[UI] Pendulum ready');
  await settle();
  // Still connecting: nothing sent, and not listening before the microphone is open.
  assert.deepEqual(run.requests, []);
  assert.equal(run.states.at(-1), 'connecting');
  run.ticket('new');
  await second;
  await settle();
  assert.deepEqual(run.requests, [{ path: '/reply', ticket: 'new', body: { notice: '[UI] Pendulum ready' } }]);
  assert.equal(run.states.at(-1), 'listening');
});

test('a notice said after a hang-up is not carried into the next call', async () => {
  const run = connectingHarness();
  const first = run.session.start();
  run.ticket('t1');
  await first;
  run.session.stop();
  run.session.say('[UI] stale');
  const second = run.session.start();
  run.ticket('t2');
  await second;
  run.session.say('[UI] fresh');
  await settle();
  assert.deepEqual(run.requests.map((item) => item.body), [{ notice: '[UI] fresh' }]);
  assert.equal(run.states.at(-1), 'listening');
});

test('a conversation the service has forgotten ends the call with a clear message', async () => {
  const states = [];
  let onChunk;
  const session = createDeepSeekVoiceWithDeps({
    fetchToken: async () => ({ provider: 'deepseek', token: 't', model: 'stella', expires_at: '', endpoint: '/x' }),
    callbacks: { onState: (state, detail) => states.push(detail ? [state, detail] : state), onToolCall() {} },
  }, {
    async openMicrophone(callback) { onChunk = callback; return { level: () => 0, stop() {} }; },
    openPlayer: () => ({ enqueue() {}, flush() {}, playing: false, level: () => 0, close() {} }),
    fetch: async () => ({ ok: false, status: 404, json: async () => ({ detail: 'unknown session' }) }),
    detector: { push: (pcm) => pcm, reset() {} },
  });
  await session.start();
  onChunk(new Int16Array([5]));
  await settle();
  assert.deepEqual(states.at(-1), ['error', 'This conversation has ended on the service; start a new one.']);
});

test('every round of calls the service hands out is run, each with the turn\'s words', async () => {
  // The service limits the rounds; the page runs whatever it is given.
  const rounds = 6;
  const replies = Array.from({ length: rounds }, (_, index) => ({ say: '', calls: [{ id: `c${index}`, name: 'set_ui_value', args: { name: 'n', value: String(index) } }] }));
  replies.push({ say: '好了。', calls: [] });
  const run = harness(replies);
  await run.session.start();
  run.speak(new Int16Array([1, 1, 1]));
  await settle();
  for (let index = 0; index < rounds; index++) {
    run.session.respondTool(`c${index}`, { status: 'ok' });
    await settle();
  }
  assert.deepEqual(run.toolCalls.map((call) => call.id), Array.from({ length: rounds }, (_, index) => `c${index}`));
  assert.ok(run.toolCalls.every((call) => call.transcript === '画一个单摆'));
  assert.equal(run.requests.filter((item) => item.path === '/reply').length, rounds + 1);
  assert.equal(run.states.at(-1), 'listening');
});

test('after a step up in steady noise the floor follows it, and speech over the noise still counts', () => {
  const detector = createUtteranceDetector();
  // Steady noise as a sine-like hum: every chunk at the same level.
  const noise = (amplitude) => new Int16Array(640).map((_, index) => (index % 2 ? amplitude : -amplitude));
  for (let index = 0; index < 100; index++) assert.equal(detector.push(noise(30)), null);
  // A fan turns on: about 0.05 RMS, far over the old floor, so it starts an utterance.
  const found = [];
  for (let index = 0; index < 750; index++) {
    const utterance = detector.push(noise(1640));
    if (utterance) found.push(utterance.length / 640);
  }
  // The noise ends one utterance once the floor has caught up (a few seconds), not at 30 s, and
  // starts no other.
  assert.equal(found.length, 1);
  assert.ok(found[0] < 150, `the noise utterance was ${found[0]} chunks`);
  // Speech over the fan, with the pauses between words, is still found.
  let utterance = null;
  for (let word = 0; word < 6; word++) {
    for (let index = 0; index < 10; index++) assert.equal(detector.push(noise(12000)), null);
    for (let index = 0; index < 3; index++) assert.equal(detector.push(noise(1640)), null);
  }
  for (let index = 0; index < 25 && !utterance; index++) utterance = detector.push(noise(1640));
  assert.ok(utterance, 'speech over the noise was found');
  assert.ok(utterance.length / 640 < 120);
});

test('a tool call the page never answers is answered as failed, and the call listens again', async () => {
  const replies = [{ say: '', calls: [{ id: 'c1', name: 'ask_agent', args: { request: 'x' } }] }, { say: '', calls: [] }];
  const states = [], requests = [];
  let onChunk;
  const session = createDeepSeekVoiceWithDeps({
    fetchToken: async () => ({ provider: 'deepseek', token: 't', model: 'stella', expires_at: '', endpoint: '/x' }),
    // The handler is stuck (a /turn request that never returns): it never answers.
    callbacks: { onState: (state) => states.push(state), onToolCall() {}, onTranscript() {} },
  }, {
    async openMicrophone(callback) { onChunk = callback; return { level: () => 0, stop() {} }; },
    openPlayer: () => ({ enqueue() {}, flush() {}, playing: false, level: () => 0, close() {} }),
    fetch: async (url, init) => {
      const path = url.slice(url.lastIndexOf('/'));
      requests.push({ path, body: typeof init.body === 'string' ? JSON.parse(init.body) : null });
      if (path === '/hear') return { ok: true, json: async () => ({ text: 'x' }) };
      return { ok: true, json: async () => replies.shift() };
    },
    detector: { push: (pcm) => pcm, reset() {} },
    // Long enough that the turn below is seen as speaking before it fires, even on a busy runner.
    toolTimeoutMs: 500,
  });
  await session.start();
  onChunk(new Int16Array([5]));
  await settle();
  assert.equal(states.at(-1), 'speaking');
  for (const deadline = Date.now() + 5000; requests.length < 3 && Date.now() < deadline;) await tick();
  await settle();
  assert.deepEqual(requests.at(-1), { path: '/reply', body: { results: [{ id: 'c1', output: { status: 'failed', reason: 'no answer within 0.5 s' } }] } });
  assert.equal(states.at(-1), 'listening');
  // A late answer from the stuck handler is not sent again.
  session.respondTool('c1', { status: 'started' });
  await settle();
  assert.equal(requests.filter((item) => item.path === '/reply').length, 2);
  session.stop();
});
