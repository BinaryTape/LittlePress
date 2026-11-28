// Gemini Live from the browser: one WebSocket, a one-time token from our server, audio in
// and out as raw PCM. The token already fixes the model, the instructions, the tools and,
// when reconnecting, where the conversation picks up; the setup message only names the model.
//
// Three things the browser has to do itself on this path:
// - play the audio chunks in order, and drop what is still queued when the user cuts in;
// - hold a notice back until the model has finished talking, or it would cut itself off;
// - reconnect: Google closes each connection after about ten minutes and says so first.

import { base64FromPcm, openMicrophone, openPlayer, pcmFromBase64, type Microphone, type Player } from './audio';
import type { CreateVoiceSession, ToolCall, VoiceState, VoiceToken } from './types';

const HOST = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage';
// One-time tokens are served by the constrained method of the alpha API.
const METHOD = 'v1alpha.GenerativeService.BidiGenerateContentConstrained';
const OUTPUT_RATE = 24000;
const RECONNECT_LIMIT = 4;

type Json = Record<string, any>;

export const createGeminiVoice: CreateVoiceSession = ({ fetchToken, callbacks }) => {
  let socket: WebSocket | null = null;
  let token: VoiceToken | null = null;
  let microphone: Microphone | null = null;
  let capture: AbortController | null = null;
  let player: Player | null = null;
  let handle: string | null = null;      // where a new connection resumes the conversation
  let ready = false;                     // setupComplete seen on the current socket
  let generating = false;                // the model is producing a turn
  let stopped = true, muted = false;
  let state: VoiceState = 'idle';
  let attempts = 0;
  let reading: Promise<void> = Promise.resolve();   // keeps server messages in arrival order
  let leaveTimer: ReturnType<typeof setTimeout> | undefined;
  const notices: string[] = [];
  const calls = new Map<string, string>();          // open tool calls: id → name
  const heard = { user: '', assistant: '' };

  const setState = (next: VoiceState, detail?: string) => { if (next !== state || detail) { state = next; callbacks.onState(next, detail); } };
  const send = (message: Json) => { if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message)); };
  const busy = () => generating || Boolean(player?.playing);
  const settle = () => {
    if (stopped || !ready) return;
    if (busy()) { setState('speaking'); return; }
    setState('listening');
    const notice = notices.shift();
    if (notice === undefined) return;
    // Text sent as realtime input is answered like something the user just said. The
    // "[UI]" / "[Agent]" prefix tells the model it is a notice from the agent behind it.
    generating = true;
    send({ realtimeInput: { text: notice } });
    setState('speaking');
  };
  const closeLine = (role: 'user' | 'assistant') => {
    if (!heard[role]) return;
    callbacks.onTranscript?.(role, heard[role], true);
    heard[role] = '';
  };

  function handleMessage(message: Json) {
    if (message.setupComplete) {
      ready = true;
      attempts = 0;
      settle();
      return;
    }
    if (message.sessionResumptionUpdate?.resumable && message.sessionResumptionUpdate.newHandle) handle = message.sessionResumptionUpdate.newHandle;
    if (message.goAway) {
      // Leave at a quiet moment before Google closes the socket; resumption keeps the context.
      clearTimeout(leaveTimer);
      const leave = () => { if (stopped) return; if (busy() && Date.now() < deadline) { leaveTimer = setTimeout(leave, 250); return; } reconnect(); };
      const deadline = Date.now() + Math.max(0, secondsOf(message.goAway.timeLeft) - 5) * 1000;
      leave();
    }
    if (message.toolCall?.functionCalls) {
      for (const call of message.toolCall.functionCalls as Json[]) {
        const id = String(call.id ?? `${call.name}-${Date.now()}`);
        calls.set(id, String(call.name));
        callbacks.onToolCall({ id, name: String(call.name), args: (call.args ?? {}) as ToolCall['args'] });
      }
    }
    if (message.toolCallCancellation?.ids) {
      const ids = (message.toolCallCancellation.ids as unknown[]).map(String);
      for (const id of ids) calls.delete(id);
      callbacks.onToolCallCancelled?.(ids);
    }
    const content = message.serverContent as Json | undefined;
    if (!content) return;
    if (content.inputTranscription?.text) {
      heard.user += content.inputTranscription.text;
      callbacks.onTranscript?.('user', heard.user, false);
    }
    if (content.outputTranscription?.text) {
      closeLine('user');
      heard.assistant += content.outputTranscription.text;
      callbacks.onTranscript?.('assistant', heard.assistant, false);
    }
    if (content.interrupted) {
      // The user cut in: what is queued was never heard, so it must not play.
      player?.flush();
      generating = false;
      closeLine('assistant');
    }
    for (const part of (content.modelTurn?.parts ?? []) as Json[]) {
      const audio = part.inlineData;
      if (!audio?.data || !String(audio.mimeType ?? '').startsWith('audio/pcm')) continue;
      closeLine('user');
      generating = true;
      player?.enqueue(pcmFromBase64(audio.data));
    }
    if (content.turnComplete || content.generationComplete) {
      generating = false;
      if (content.turnComplete) closeLine('assistant');
    }
    settle();
  }

  async function connect() {
    if (stopped) return;
    setState('connecting');
    ready = false;
    generating = false;
    try {
      // A token is good for one connection, and a conversation resumes only when its handle
      // is locked into the token: a handle sent from here in `setup` is ignored and the
      // model starts over. So every connection asks the server for a token of its own.
      token = await fetchToken('gemini', handle ? { resume: handle } : undefined);
      if (stopped || !token) return;
      const current = new WebSocket(`${HOST}.${METHOD}?access_token=${encodeURIComponent(token.token)}`);
      socket = current;
      current.onopen = () => {
        const model = token!.model.startsWith('models/') ? token!.model : `models/${token!.model}`;
        send({ setup: { model } });
      };
      current.onmessage = event => {
        const raw = event.data;
        reading = reading.then(async () => {
          if (socket !== current) return;
          const text = typeof raw === 'string' ? raw : raw instanceof Blob ? await raw.text() : new TextDecoder().decode(raw as ArrayBuffer);
          handleMessage(JSON.parse(text));
        }).catch(error => console.warn('gemini message', error));
      };
      current.onclose = event => {
        if (socket !== current) return;
        socket = null;
        ready = false;
        if (stopped) return;
        // A socket that never got as far as setup means the token or the handle was refused.
        if (++attempts > RECONNECT_LIMIT) { fail(`connection closed (${event.code}${event.reason ? ` ${event.reason}` : ''})`); return; }
        setTimeout(() => void connect(), Math.min(4000, 300 * 2 ** (attempts - 1)));
      };
    } catch (error) {
      fail(error instanceof Error ? error.message : String(error));
    }
  }

  function reconnect() {
    const old = socket;
    socket = null;
    ready = false;
    old?.close(1000);
    void connect();
  }

  function release() {
    clearTimeout(leaveTimer);
    const old = socket;
    socket = null;
    old?.close(1000);
    capture?.abort();
    capture = null;
    microphone = null;
    player?.close();
    player = null;
    ready = generating = false;
    notices.length = 0;
    calls.clear();
  }

  function fail(detail: string) {
    stopped = true;
    release();
    setState('error', detail);
  }

  return {
    provider: 'gemini',
    async start() {
      if (!stopped) return;
      stopped = false;
      attempts = 0;
      handle = null;
      token = null;
      setState('connecting');
      const starting = new AbortController();
      capture = starting;
      try {
        player = openPlayer(OUTPUT_RATE, settle);
        const acquired = await openMicrophone(pcm => {
          if (ready && !muted) send({ realtimeInput: { audio: { data: base64FromPcm(pcm), mimeType: 'audio/pcm;rate=16000' } } });
        }, starting.signal);
        if (starting.signal.aborted) return;
        microphone = acquired;
      } catch (error) {
        if (starting.signal.aborted) return;
        fail(error instanceof Error ? error.message : String(error));
        return;
      }
      await connect();
    },
    stop() {
      if (stopped) return;
      stopped = true;
      release();
      setState('closed');
    },
    respondTool(id, result) {
      const name = calls.get(id);
      if (name === undefined) return;      // cancelled, or answered already
      calls.delete(id);
      // The tools are declared non-blocking, so the answer says when the model may talk about
      // it: once it is quiet. The extended-thinking models take no such hint.
      const scheduling = token?.model.includes('extended-thinking') ? {} : { scheduling: 'WHEN_IDLE' };
      send({ toolResponse: { functionResponses: [{ id, name, response: result, ...scheduling }] } });
    },
    say(text) {
      notices.push(text);
      settle();
    },
    setMuted(value) {
      if (muted === value) return;
      muted = value;
      if (muted && ready) send({ realtimeInput: { audioStreamEnd: true } });
    },
    levels: () => ({ mic: muted ? 0 : microphone?.level() ?? 0, voice: player?.level() ?? 0 }),
  };
};

/** A protobuf Duration on the wire: "57s" or "57.5s". */
function secondsOf(duration: unknown): number {
  const value = Number.parseFloat(String(duration ?? ''));
  return Number.isFinite(value) ? value : 30;
}
