import test from 'node:test';
import assert from 'node:assert/strict';
import { createOpenAiVoiceWithDeps } from '../src/playground/aegis/live/voice/openai.ts';

function createHarness(endpoint = 'https://api.openai.com/v1/realtime/calls') {
  const states = [];
  const toolCalls = [];
  const transcripts = [];
  const sent = [];
  const fetchCalls = [];
  const track = { enabled: true, stopped: false, stop() { this.stopped = true; } };
  const fakeStream = { getAudioTracks: () => [track], getTracks: () => [track] };
  const fakeAudio = { autoplay: true, srcObject: null, paused: false, played: false, pause() { this.paused = true; }, play() { this.played = true; return Promise.resolve(); } };

  let fakeDc = null;
  let fakePc = null;

  const session = createOpenAiVoiceWithDeps(
    {
      fetchToken: async () => ({
        provider: 'openai',
        token: 'ek_test_123',
        model: 'gpt-realtime',
        expires_at: '2026-11-19T12:00:00Z',
        endpoint,
      }),
      callbacks: {
        onState: (state, detail) => states.push(detail ? [state, detail] : [state]),
        onToolCall: call => toolCalls.push(call),
        onTranscript: (role, text, final) => transcripts.push([role, text, final]),
      },
    },
    {
      getUserMedia: async () => fakeStream,
      createAudio: () => fakeAudio,
      createPeerConnection: () => {
        fakePc = {
          connectionState: 'new',
          tracks: [],
          localDescription: null,
          remoteDescription: null,
          ontrack: null,
          onconnectionstatechange: null,
          closed: false,
          addTrack(t, s) { this.tracks.push([t, s]); },
          createDataChannel(name) {
            fakeDc = {
              label: name,
              readyState: 'connecting',
              onopen: null,
              onmessage: null,
              onclose: null,
              onerror: null,
              closed: false,
              send(data) { sent.push(JSON.parse(data)); },
              close() { this.closed = true; this.readyState = 'closed'; },
            };
            return fakeDc;
          },
          async createOffer() { return { type: 'offer', sdp: 'v=0\r\noffer' }; },
          async setLocalDescription(desc) { this.localDescription = desc; },
          async setRemoteDescription(desc) { this.remoteDescription = desc; },
          close() { this.closed = true; this.connectionState = 'closed'; },
        };
        return fakePc;
      },
      fetch: async (url, init) => {
        fetchCalls.push({ url, init });
        return { ok: true, status: 201, text: async () => 'v=0\r\nanswer' };
      },
    },
  );

  const openChannel = () => { fakeDc.readyState = 'open'; fakeDc.onopen?.(); };
  const receive = event => fakeDc.onmessage?.({ data: JSON.stringify(event) });

  return { session, states, toolCalls, transcripts, sent, fetchCalls, track, fakeAudio, getPc: () => fakePc, getDc: () => fakeDc, openChannel, receive };
}

test('connects via GA WebRTC SDP exchange, handles tool calls, queues notices, and cleans up on stop', async () => {
  const h = createHarness();
  await h.session.start();

  assert.equal(h.fetchCalls.length, 1);
  assert.equal(h.fetchCalls[0].url, 'https://api.openai.com/v1/realtime/calls');
  assert.equal(h.fetchCalls[0].init.headers.Authorization, 'Bearer ek_test_123');
  assert.equal(h.fetchCalls[0].init.headers['Content-Type'], 'application/sdp');
  assert.equal(h.fetchCalls[0].init.body, 'v=0\r\noffer');
  assert.equal(h.getPc().remoteDescription.sdp, 'v=0\r\nanswer');
  assert.equal(h.getDc().label, 'oai-events');

  h.openChannel();
  assert.deepEqual(h.states, [['connecting'], ['listening']]);

  // Tool call arrives while response is still active; duplicate event for same call_id is ignored.
  h.receive({ type: 'response.created' });
  h.receive({ type: 'response.function_call_arguments.done', call_id: 'call_1', name: 'ask_agent', arguments: '{"request":"pendulum"}' });
  h.receive({ type: 'response.output_item.done', item: { type: 'function_call', call_id: 'call_1', name: 'ask_agent', arguments: '{"request":"pendulum"}' } });
  assert.deepEqual(h.toolCalls, [{ id: 'call_1', name: 'ask_agent', args: { request: 'pendulum' } }]);

  // Responding immediately sends function_call_output, but defers response.create until response.done!
  h.session.respondTool('call_1', { status: 'started', job_id: 'j1' });
  assert.equal(h.sent.length, 1);
  assert.equal(h.sent[0].type, 'conversation.item.create');
  assert.equal(h.sent[0].item.type, 'function_call_output');
  assert.equal(h.sent[0].item.call_id, 'call_1');

  // Queue a notice while still generating; tool reply must go first on response.done.
  h.session.say('[UI] Pendulum is ready');
  h.receive({ type: 'response.done', response: { output: [] } });
  assert.equal(h.sent.length, 2);
  // Acknowledging the first job must not start another job for the same utterance.
  assert.deepEqual(h.sent[1], { type: 'response.create', response: { tool_choice: 'none' } });

  // Model speaks filler; audio keeps playing after response.done, so queued notice waits!
  h.receive({ type: 'response.created' });
  h.receive({ type: 'output_audio_buffer.started' });
  h.receive({ type: 'response.output_audio_transcript.delta', delta: 'Sure, ' });
  h.receive({ type: 'response.output_audio_transcript.done', transcript: 'Sure, one moment.' });
  h.receive({ type: 'response.done', response: { output: [] } });
  assert.equal(h.sent.length, 2); // still waiting for output_audio_buffer.stopped!

  // Audio playback finishes -> queued notice is delivered as a system item with tool_choice='none'!
  h.receive({ type: 'output_audio_buffer.stopped' });
  assert.equal(h.sent.length, 4);
  assert.equal(h.sent[2].type, 'conversation.item.create');
  assert.equal(h.sent[2].item.role, 'system');
  assert.equal(h.sent[2].item.content[0].text, '[UI] Pendulum is ready');
  assert.deepEqual(h.sent[3], { type: 'response.create', response: { tool_choice: 'none' } });

  // A new user utterance can still start a new job.
  h.receive({ type: 'input_audio_buffer.speech_started' });
  h.receive({ type: 'input_audio_buffer.speech_stopped' });
  h.receive({ type: 'conversation.item.input_audio_transcription.completed', transcript: 'Compare it with a spring' });
  h.receive({ type: 'response.created' });
  h.receive({ type: 'response.function_call_arguments.done', call_id: 'call_2', name: 'ask_agent', arguments: '{"request":"Compare it with a spring"}' });
  assert.deepEqual(h.toolCalls.at(-1), { id: 'call_2', name: 'ask_agent', args: { request: 'Compare it with a spring' } });
  assert.deepEqual(h.transcripts, [
    ['assistant', 'Sure, ', false],
    ['assistant', 'Sure, one moment.', true],
    ['user', 'Compare it with a spring', true],
  ]);

  h.session.setMuted(true);
  assert.equal(h.track.enabled, false);
  h.session.stop();
  assert.equal(h.track.stopped, true);
  assert.equal(h.getPc().closed, true);
  assert.equal(h.fakeAudio.paused, true);
  assert.deepEqual(h.states.at(-1), ['closed']);
});

test('the studio endpoint gets its one-time ticket outside Authorization', async () => {
  const h = createHarness('/api/aegis/live/openai/call?session=s1');
  await h.session.start();

  assert.equal(h.fetchCalls[0].url, '/api/aegis/live/openai/call?session=s1');
  assert.equal(h.fetchCalls[0].init.headers['X-Aegis-Call-Ticket'], 'ek_test_123');
  assert.equal(h.fetchCalls[0].init.headers.Authorization, undefined);
  h.session.stop();
});

test('defers queued notice while user is speaking and releases on speech_stopped', async () => {
  const h = createHarness();
  await h.session.start();
  h.openChannel();

  h.receive({ type: 'input_audio_buffer.speech_started' });
  h.session.say('[Agent] Calculation complete');
  assert.equal(h.sent.length, 0);

  h.receive({ type: 'input_audio_buffer.speech_stopped' });
  assert.equal(h.sent.length, 2);
  assert.equal(h.sent[0].item.role, 'system');
  assert.equal(h.sent[0].item.content[0].text, '[Agent] Calculation complete');
  assert.deepEqual(h.sent[1], { type: 'response.create', response: { tool_choice: 'none' } });
  h.session.stop();
});
