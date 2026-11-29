// OpenAI Realtime from the browser: one WebRTC PeerConnection with a one-time client secret
// from our server. Audio rides on native WebRTC tracks (browser echo cancellation and
// server-VAD barge-in come for free); tool calls, transcripts and notices ride on the
// `oai-events` data channel.
//
// Two things the adapter coordinates on the data channel:
// - tool results (`function_call_output`) are sent immediately, while `response.create` waits
//   until the current server response finishes so OpenAI never rejects with
//   `conversation_already_has_active_response`;
// - `say()` notices queue until the model is neither generating nor playing audio and the user
//   is not mid-sentence, so notices never cut off speech.

import type { Meter } from './audio';
import type { CreateVoiceSession, ToolCall, VoiceCallbacks, VoiceSession, VoiceState, VoiceToken } from './types';

const DEFAULT_ENDPOINT = 'https://api.openai.com/v1/realtime/calls';
const DATA_CHANNEL_NAME = 'oai-events';

type Json = Record<string, any>;

export interface OpenAiVoiceDeps {
  createPeerConnection?: () => RTCPeerConnection;
  getUserMedia?: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
  fetch?: typeof globalThis.fetch;
  createAudio?: () => HTMLAudioElement;
  /** Measures a stream for the page's level display. Without it the levels read zero. */
  openMeter?: (stream: MediaStream) => Meter | null;
}

export function createOpenAiVoiceWithDeps(
  options: { fetchToken: (provider: 'openai' | 'gemini') => Promise<VoiceToken>; callbacks: VoiceCallbacks },
  deps: OpenAiVoiceDeps = {},
): VoiceSession {
  const { fetchToken, callbacks } = options;

  let pc: RTCPeerConnection | null = null;
  let channel: RTCDataChannel | null = null;
  let stream: MediaStream | null = null;
  let audio: HTMLAudioElement | null = null;
  // Level readings for the page's display; absent where there is no audio API (tests).
  let micMeter: Meter | null = null;
  let voiceMeter: Meter | null = null;

  let stopped = true;
  let ready = false;
  let muted = false;
  let generating = false;
  let audioPlaying = false;
  let userSpeaking = false;
  let pendingToolReply = false;
  let state: VoiceState = 'idle';

  const notices: string[] = [];
  const openCalls = new Set<string>();
  const seenCalls = new Set<string>();
  const heard = { user: '', assistant: '' };

  const setState = (next: VoiceState, detail?: string) => {
    if (next !== state || detail) {
      state = next;
      callbacks.onState(next, detail);
    }
  };

  const send = (payload: Json): boolean => {
    if (!channel || channel.readyState !== 'open') return false;
    channel.send(JSON.stringify(payload));
    return true;
  };

  const closeLine = (role: 'user' | 'assistant', finalText?: string) => {
    const text = (finalText ?? heard[role]).trim();
    heard[role] = '';
    if (text) callbacks.onTranscript?.(role, text, true);
  };

  const settle = () => {
    if (stopped || !ready) return;

    // 1. Acknowledge the tool output without starting more work for the same utterance.
    if (pendingToolReply && !generating) {
      pendingToolReply = false;
      generating = true;
      send({ type: 'response.create', response: { tool_choice: 'none' } });
      setState('speaking');
      return;
    }

    if (generating || audioPlaying) {
      setState('speaking');
      return;
    }

    setState('listening');

    // 2. Deliver queued `[UI]` / `[Agent]` notices as system items with tool_choice='none'
    //    only while fully idle and the user is quiet, so notices never trigger spurious tools.
    if (userSpeaking) return;
    const notice = notices.shift();
    if (notice === undefined) return;
    if (!send({
      type: 'conversation.item.create',
      item: {
        type: 'message',
        role: 'system',
        content: [{ type: 'input_text', text: notice }],
      },
    })) {
      notices.unshift(notice);
      return;
    }
    generating = true;
    send({ type: 'response.create', response: { tool_choice: 'none' } });
    setState('speaking');
  };

  function emitToolCall(callId: unknown, name: unknown, rawArgs: unknown) {
    const id = String(callId ?? '');
    const fnName = String(name ?? '');
    if (!id || !fnName || seenCalls.has(id)) return;
    seenCalls.add(id);
    openCalls.add(id);
    let args: Record<string, unknown> = {};
    if (typeof rawArgs === 'string' && rawArgs.trim()) {
      try {
        const parsed = JSON.parse(rawArgs);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) args = parsed as Record<string, unknown>;
      } catch (_) {
        args = {};
      }
    } else if (rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)) {
      args = rawArgs as Record<string, unknown>;
    }
    callbacks.onToolCall({ id, name: fnName, args } satisfies ToolCall);
  }

  function handleEvent(event: Json) {
    const type = String(event.type ?? '');
    if (!type) return;

    if (type === 'response.created') {
      generating = true;
      settle();
      return;
    }

    if (type === 'response.done') {
      generating = false;
      const outputs = Array.isArray(event.response?.output) ? (event.response.output as Json[]) : [];
      for (const item of outputs) {
        if (item?.type === 'function_call') emitToolCall(item.call_id, item.name, item.arguments);
      }
      if (heard.assistant) closeLine('assistant');
      settle();
      return;
    }

    if (type === 'output_audio_buffer.started') {
      audioPlaying = true;
      settle();
      return;
    }

    if (type === 'output_audio_buffer.stopped' || type === 'output_audio_buffer.cleared') {
      audioPlaying = false;
      if (type === 'output_audio_buffer.cleared' && heard.assistant) closeLine('assistant');
      settle();
      return;
    }

    if (type === 'input_audio_buffer.speech_started') {
      userSpeaking = true;
      // Server VAD cuts off playback on barge-in.
      audioPlaying = false;
      if (heard.assistant) closeLine('assistant');
      setState('listening');
      return;
    }

    if (type === 'input_audio_buffer.speech_stopped') {
      userSpeaking = false;
      settle();
      return;
    }

    if (type === 'response.function_call_arguments.done') {
      emitToolCall(event.call_id, event.name, event.arguments);
      return;
    }

    if (type === 'response.output_item.done' && event.item?.type === 'function_call') {
      emitToolCall(event.item.call_id, event.item.name, event.item.arguments);
      return;
    }

    if (type === 'conversation.item.input_audio_transcription.delta') {
      if (typeof event.delta === 'string' && event.delta) {
        heard.user += event.delta;
        callbacks.onTranscript?.('user', heard.user, false);
      }
      return;
    }

    if (type === 'conversation.item.input_audio_transcription.completed') {
      closeLine('user', typeof event.transcript === 'string' ? event.transcript : undefined);
      return;
    }

    if (type === 'response.output_audio_transcript.delta' || type === 'response.audio_transcript.delta') {
      if (typeof event.delta === 'string' && event.delta) {
        closeLine('user');
        heard.assistant += event.delta;
        callbacks.onTranscript?.('assistant', heard.assistant, false);
      }
      return;
    }

    if (type === 'response.output_audio_transcript.done' || type === 'response.audio_transcript.done') {
      closeLine('user');
      closeLine('assistant', typeof event.transcript === 'string' ? event.transcript : undefined);
      return;
    }

    if (type === 'error') {
      const code = String(event.error?.code ?? '');
      const message = String(event.error?.message ?? 'OpenAI Realtime error');
      if (code === 'conversation_already_has_active_response') {
        generating = true;
        return;
      }
      if (code === 'session_expired' || code === 'invalid_api_key' || code === 'authentication_error') {
        fail(message);
      } else {
        console.warn('openai realtime error', code, message);
      }
    }
  }

  function release() {
    ready = false;
    generating = false;
    audioPlaying = false;
    userSpeaking = false;
    pendingToolReply = false;
    notices.length = 0;
    openCalls.clear();
    seenCalls.clear();
    heard.user = '';
    heard.assistant = '';

    const dc = channel;
    channel = null;
    if (dc) {
      dc.onopen = null;
      dc.onmessage = null;
      dc.onclose = null;
      dc.onerror = null;
      try { dc.close(); } catch (_) { /* already closed */ }
    }

    const peer = pc;
    pc = null;
    if (peer) {
      peer.ontrack = null;
      peer.onconnectionstatechange = null;
      try { peer.close(); } catch (_) { /* already closed */ }
    }

    micMeter?.close();
    voiceMeter?.close();
    micMeter = voiceMeter = null;

    const mic = stream;
    stream = null;
    if (mic) {
      for (const track of mic.getTracks()) {
        try { track.stop(); } catch (_) { /* ignore */ }
      }
    }

    const el = audio;
    audio = null;
    if (el) {
      try { el.pause(); } catch (_) { /* ignore */ }
      el.srcObject = null;
    }
  }

  function fail(detail: string) {
    stopped = true;
    release();
    setState('error', detail);
  }

  return {
    provider: 'openai',

    async start() {
      if (!stopped) return;
      stopped = false;
      setState('connecting');

      try {
        const getUserMedia = deps.getUserMedia
          ?? ((constraints: MediaStreamConstraints) => navigator.mediaDevices.getUserMedia(constraints));
        stream = await getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        });
        if (stopped) { release(); return; }
        micMeter = deps.openMeter?.(stream) ?? null;

        const token = await fetchToken('openai');
        if (stopped) { release(); return; }

        const createPc = deps.createPeerConnection ?? (() => new RTCPeerConnection());
        const peer = createPc();
        pc = peer;

        const createAudio = deps.createAudio ?? (() => {
          const el = document.createElement('audio');
          el.autoplay = true;
          return el;
        });
        audio = createAudio();
        peer.ontrack = (event: RTCTrackEvent) => {
          if (pc !== peer || !audio) return;
          const heard = event.streams?.[0] ?? new MediaStream([event.track]);
          audio.srcObject = heard;
          void audio.play?.().catch(() => {});
          voiceMeter?.close();
          voiceMeter = deps.openMeter?.(heard) ?? null;
        };
        peer.onconnectionstatechange = () => {
          if (pc !== peer || stopped) return;
          if (peer.connectionState === 'failed') fail('WebRTC connection failed');
          else if (peer.connectionState === 'closed') {
            stopped = true;
            release();
            setState('closed');
          }
        };

        for (const track of stream.getAudioTracks()) {
          track.enabled = !muted;
          peer.addTrack(track, stream);
        }

        const dc = peer.createDataChannel(DATA_CHANNEL_NAME);
        channel = dc;
        dc.onopen = () => {
          if (channel !== dc || stopped) return;
          ready = true;
          settle();
        };
        dc.onmessage = (event: MessageEvent) => {
          if (channel !== dc || stopped) return;
          try {
            handleEvent(JSON.parse(String(event.data)));
          } catch (error) {
            console.warn('openai message', error);
          }
        };
        dc.onerror = () => {
          if (channel !== dc || stopped) return;
          fail('OpenAI data channel error');
        };
        dc.onclose = () => {
          if (channel !== dc || stopped) return;
          stopped = true;
          release();
          setState('closed');
        };

        const offer = await peer.createOffer();
        if (stopped || pc !== peer) { release(); return; }
        await peer.setLocalDescription(offer);
        if (stopped || pc !== peer) { release(); return; }

        const fetchFn = deps.fetch ?? globalThis.fetch.bind(globalThis);
        const endpoint = token.endpoint || DEFAULT_ENDPOINT;
        // The studio's own (same-origin) endpoint takes its one-time ticket in a header of its own:
        // Authorization carries the studio token on every request to the service.
        const response = await fetchFn(endpoint, {
          method: 'POST',
          headers: {
            ...(endpoint.startsWith('/') ? { 'X-Aegis-Call-Ticket': token.token } : { Authorization: `Bearer ${token.token}` }),
            'Content-Type': 'application/sdp',
          },
          body: offer.sdp,
        });
        if (stopped || pc !== peer) { release(); return; }
        if (!response.ok) {
          const text = await response.text().catch(() => '');
          fail(`OpenAI WebRTC failed (${response.status}): ${text.slice(0, 200)}`);
          return;
        }
        const answerSdp = await response.text();
        if (stopped || pc !== peer) { release(); return; }
        await peer.setRemoteDescription({ type: 'answer', sdp: answerSdp });
      } catch (error) {
        if (!stopped) fail(error instanceof Error ? error.message : String(error));
      }
    },

    stop() {
      if (stopped) return;
      stopped = true;
      release();
      setState('closed');
    },

    respondTool(id, result) {
      if (!openCalls.delete(id)) return;
      if (!send({
        type: 'conversation.item.create',
        item: {
          type: 'function_call_output',
          call_id: id,
          output: JSON.stringify(result),
        },
      })) return;
      pendingToolReply = true;
      settle();
    },

    say(text) {
      notices.push(text);
      settle();
    },

    setMuted(value) {
      muted = value;
      if (!stream) return;
      for (const track of stream.getAudioTracks()) track.enabled = !muted;
    },

    levels: () => ({ mic: muted ? 0 : micMeter?.level() ?? 0, voice: voiceMeter?.level() ?? 0 }),
  };
}

