// DeepSeek voice: DeepSeek has no realtime voice model, so a call is made of three requests to
// our service, which holds the key. The microphone stays open; when the user stops talking
// (about 0.8 s of quiet) the utterance goes to `/hear` as WAV, the text goes to `/reply`,
// where a chat model with the same instructions and tools as the realtime models answers, and
// its words come back from `/speech` as 24 kHz PCM, played while they arrive.
//
// While the desk is thinking or talking the microphone is not listened to, so it cannot hear
// itself; the user cannot cut in. Notices wait until it is quiet, as with the other providers;
// one that comes while the call is still connecting waits until the microphone is open.
//
// The service limits how many rounds of tool calls one thing the user says may take, so every
// call it hands out is run here. Each call carries the words of the turn that produced it. A call
// the page has not answered within `TOOL_SECONDS` is answered as failed, so a stuck handler cannot
// keep the microphone ignored.

import { rmsOf } from './audio.ts';
import type { Microphone, Player } from './audio';
import type { CreateVoiceSession, ToolCall, VoiceSession, VoiceState, VoiceToken } from './types';

const OUTPUT_RATE = 24000;
const INPUT_RATE = 16000;
const QUIETEST_VOICE = 0.006;
/** How long a tool call may stay unanswered (an `ask_agent` call waits for /turn to accept it). */
export const TOOL_SECONDS = 20;

/**
 * 40 ms chunks: speech starts after 120 ms of voice and ends after 800 ms of quiet. The noise
 * floor rises to the quietest chunk of the last `floorWindowChunks` (3 s) when that is louder.
 */
export interface UtteranceOptions {
  startChunks?: number;
  endChunks?: number;
  preRollChunks?: number;
  minSpeechChunks?: number;
  maxChunks?: number;
  floorWindowChunks?: number;
}

export interface UtteranceDetector {
  /** Takes the next chunk; returns a whole utterance when the user has just stopped talking. */
  push(pcm: Int16Array): Int16Array | null;
  reset(): void;
}

function concat(chunks: Int16Array[]): Int16Array {
  const out = new Int16Array(chunks.reduce((total, chunk) => total + chunk.length, 0));
  let at = 0;
  for (const chunk of chunks) { out.set(chunk, at); at += chunk.length; }
  return out;
}

/**
 * Finds utterances by loudness against the room's own noise floor. The chunks just before
 * speech starts are kept, so the first syllable is not cut; a cough shorter than
 * `minSpeechChunks` of voice is dropped.
 *
 * The floor follows quiet chunks down and up. A sudden rise in steady noise makes every chunk
 * louder than the old floor, so no chunk is quiet; the floor then rises to the quietest chunk
 * of the last few seconds. Speech always has quieter moments between words within that time,
 * steady noise does not, so the floor settles on the noise and the utterance it started ends
 * after `endChunks`, instead of running to `maxChunks` and sending noise to recognition.
 */
export function createUtteranceDetector(options: UtteranceOptions = {}): UtteranceDetector {
  const startChunks = options.startChunks ?? 3, endChunks = options.endChunks ?? 20;
  const preRoll = options.preRollChunks ?? 8, minSpeech = options.minSpeechChunks ?? 8;
  const maxChunks = options.maxChunks ?? 750, floorWindow = options.floorWindowChunks ?? 75;
  let floor = 0.002, run = 0, quiet = 0, voiced = 0, speaking = false;
  let before: Int16Array[] = [], chunks: Int16Array[] = [];
  // The levels of the latest chunks, kept across utterances.
  const recent: number[] = [];
  const reset = () => { run = quiet = voiced = 0; speaking = false; before = []; chunks = []; };
  return {
    push(pcm) {
      const level = rmsOf(pcm, 0x8000);
      recent.push(level);
      if (recent.length > floorWindow) recent.shift();
      if (recent.length === floorWindow) floor = Math.max(floor, Math.min(...recent));
      // A laptop microphone with noise suppression gives quiet speech an RMS near 0.01, so the
      // fixed minimum stays well under that; a noisy room raises the bar through its floor.
      const voice = level > Math.max(QUIETEST_VOICE, floor * 3);
      if (!speaking) {
        // The chunks that start speech plus `preRoll` before them.
        before.push(pcm);
        if (before.length > preRoll + startChunks) before.shift();
        if (!voice) {
          run = 0;
          floor = floor * 0.95 + level * 0.05;
          return null;
        }
        if (++run < startChunks) return null;
        speaking = true;
        chunks = before;
        before = [];
        voiced = run;
        quiet = 0;
        return null;
      }
      chunks.push(pcm);
      if (voice) { voiced++; quiet = 0; } else quiet++;
      if (quiet < endChunks && chunks.length < maxChunks) return null;
      const done = voiced >= minSpeech ? concat(chunks) : null;
      reset();
      return done;
    },
    reset,
  };
}

/** 16-bit mono PCM in a WAV file, as DeepSeek speech recognition takes it. */
export function wavFromPcm(pcm: Int16Array, rate: number): Uint8Array {
  const bytes = new Uint8Array(44 + pcm.byteLength), view = new DataView(bytes.buffer);
  const text = (at: number, value: string) => { for (let index = 0; index < value.length; index++) bytes[at + index] = value.charCodeAt(index); };
  text(0, 'RIFF'); view.setUint32(4, 36 + pcm.byteLength, true); text(8, 'WAVE');
  text(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  text(36, 'data'); view.setUint32(40, pcm.byteLength, true);
  bytes.set(new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength), 44);
  return bytes;
}

interface DeskReply {
  say?: string;
  calls?: ToolCall[];
}

export interface DeepSeekDeps {
  openMicrophone(onChunk: (pcm: Int16Array) => void, signal: AbortSignal): Promise<Microphone>;
  openPlayer(rate: number, onIdle: () => void): Player;
  fetch: typeof fetch;
  detector?: UtteranceDetector;
  toolTimeoutMs?: number;
}

class CallRefused extends Error {}

const SESSION_GONE = 'This conversation has ended on the service; start a new one.';

export function createDeepSeekVoiceWithDeps(options: Parameters<CreateVoiceSession>[0], deps: DeepSeekDeps): VoiceSession {
  const { fetchToken, callbacks } = options;
  const detector = deps.detector ?? createUtteranceDetector();
  let token: VoiceToken | null = null;
  let microphone: Microphone | null = null;
  let player: Player | null = null;
  let call: AbortController | null = null;
  let stopped = true, muted = false;
  let live = false;              // this call's ticket, player and microphone are all in place
  let thinking = false;          // a request to the desk is under way
  let downloading = false;       // speech still arriving
  let state: VoiceState = 'idle';
  let queued = 0;                // desk steps waiting their turn
  let generation = 0;            // which call a queued step belongs to
  let line: Promise<void> = Promise.resolve();   // one desk step at a time, in order
  let turnWords = '';            // what the user said in the turn under way
  const notices: string[] = [];
  const open = new Map<string, ReturnType<typeof setTimeout>>();   // tool calls waiting for respondTool, with their timeouts
  const toolMs = deps.toolTimeoutMs ?? TOOL_SECONDS * 1000;
  let results: { id: string; output: Record<string, unknown> }[] = [];

  const setState = (next: VoiceState, detail?: string) => { if (next !== state || detail) { state = next; callbacks.onState(next, detail); } };
  const busy = () => thinking || queued > 0 || downloading || open.size > 0 || Boolean(player?.playing);

  async function request(path: string, body: BodyInit, type: string): Promise<Response> {
    const response = await deps.fetch(`${token!.endpoint}${path}`, {
      method: 'POST', credentials: 'same-origin', signal: call?.signal, body,
      // Authorization (or the token cookie) carries the studio token; the call's ticket has its own header.
      headers: { 'X-Aegis-Call-Ticket': token!.token, 'Content-Type': type },
    });
    if (response.ok) return response;
    let detail = `${path.slice(1)} failed (${response.status})`;
    try {
      const told = (await response.json() as { detail?: unknown }).detail;
      if (typeof told === 'string') detail = told;
      else if (told && typeof told === 'object' && typeof (told as { message?: unknown }).message === 'string') detail = (told as { message: string }).message;
    } catch { /* not JSON */ }
    if (response.status === 403 || response.status === 429) throw new CallRefused(detail);
    // The service no longer knows the conversation (it restarted or forgot it): no retry helps.
    if (response.status === 404) throw new CallRefused(SESSION_GONE);
    throw new Error(detail);
  }

  function settle() {
    // Until the call is live, notices wait for it and the state stays 'connecting'.
    if (stopped || !live) return;
    if (busy()) { setState('speaking'); return; }
    const notice = notices.shift();
    if (notice !== undefined) { void step({ notice }); return; }
    turnWords = '';
    detector.reset();
    setState('listening');
  }

  function guard(work: () => Promise<void>): Promise<void> {
    const mine = generation;
    queued++;
    setState('speaking');
    line = line.then(async () => {
      if (mine !== generation) return;
      queued--;
      if (stopped) return;
      thinking = true;
      try {
        await work();
      } catch (error) {
        // After a hang-up (and maybe a new call) the error belongs to a call that is over.
        if (stopped || mine !== generation) return;
        if (error instanceof CallRefused) { fail(error.message); return; }
        // One failed request does not end the call: say so in the console and listen again.
        console.warn('deepseek voice', error);
      } finally {
        if (mine === generation) thinking = false;
      }
      if (mine === generation) settle();
    });
    return line;
  }

  async function heard(pcm: Int16Array) {
    await guard(async () => {
      const wav = wavFromPcm(pcm, INPUT_RATE);
      const answer = await (await request('/hear', new Blob([wav as BlobPart], { type: 'audio/wav' }), 'audio/wav')).json() as { text?: string };
      const text = (answer.text ?? '').trim();
      if (!text || stopped) return;
      callbacks.onTranscript?.('user', text, true);
      turnWords = text;
      await desk({ user: text });
    });
  }

  function step(body: Record<string, unknown>) {
    return guard(() => desk(body));
  }

  async function desk(body: Record<string, unknown>) {
    const answer = await (await request('/reply', JSON.stringify(body), 'application/json')).json() as DeskReply;
    if (stopped) return;
    const calls = Array.isArray(answer.calls) ? answer.calls : [];
    // Calls first, so the agent starts while the desk is still talking.
    if (calls.length > 0) {
      results = [];
      for (const item of calls) {
        open.set(item.id, setTimeout(() => answerTool(item.id, { status: 'failed', reason: `no answer within ${toolMs / 1000} s` }), toolMs));
      }
      for (const item of calls) callbacks.onToolCall({ ...item, transcript: turnWords });
    }
    const say = (answer.say ?? '').trim();
    if (say) {
      callbacks.onTranscript?.('assistant', say, true);
      await speak(say);
    }
  }

  async function speak(text: string) {
    // This call's player, taken once: speech still arriving after a hang-up and a new call must
    // not play into the new call's player or clear its flag.
    const mine = generation, target = player;
    downloading = true;
    try {
      const response = await request('/speech', JSON.stringify({ text }), 'application/json');
      const reader = response.body?.getReader();
      let spare: number | null = null;
      while (reader && !stopped && mine === generation) {
        const { done, value } = await reader.read();
        if (done || !value) break;
        // A chunk may end in the middle of a sample.
        let bytes = value;
        if (spare !== null) { const joined = new Uint8Array(bytes.length + 1); joined[0] = spare; joined.set(bytes, 1); bytes = joined; spare = null; }
        if (bytes.length % 2 === 1) { spare = bytes[bytes.length - 1]; bytes = bytes.subarray(0, bytes.length - 1); }
        if (bytes.length === 0) continue;
        const copy = new Uint8Array(bytes);
        target?.enqueue(new Int16Array(copy.buffer));
      }
    } finally {
      if (mine === generation) downloading = false;
    }
  }

  /** One tool call's answer; once every call of the round has one, they all go to the desk. */
  function answerTool(id: string, result: Record<string, unknown>) {
    const timer = open.get(id);
    if (timer === undefined) return;
    clearTimeout(timer);
    open.delete(id);
    results.push({ id, output: result });
    if (open.size === 0) {
      const answered = results;
      results = [];
      void step({ results: answered });
    }
  }

  function fail(detail: string) {
    stopped = true;
    release();
    setState('error', detail);
  }

  function release() {
    call?.abort();
    call = null;
    live = false;
    token = null;
    microphone?.stop();
    microphone = null;
    player?.close();
    player = null;
    notices.length = 0;
    for (const timer of open.values()) clearTimeout(timer);
    open.clear();
    results = [];
    turnWords = '';
    thinking = downloading = false;
    queued = 0;
    generation++;
    line = Promise.resolve();
    detector.reset();
  }

  return {
    provider: 'deepseek',
    async start() {
      if (!stopped) return;
      stopped = false;
      notices.length = 0;
      const current = new AbortController();
      call = current;
      setState('connecting');
      try {
        token = await fetchToken('deepseek');
        if (current.signal.aborted) return;
        player = deps.openPlayer(OUTPUT_RATE, () => settle());
        const acquired = await deps.openMicrophone(pcm => {
          if (stopped || !live || muted || busy()) return;
          const utterance = detector.push(pcm);
          if (utterance) void heard(utterance);
        }, current.signal);
        if (current.signal.aborted) { acquired.stop(); return; }
        microphone = acquired;
      } catch (error) {
        if (current.signal.aborted) return;
        fail(error instanceof Error ? error.message : String(error));
        return;
      }
      live = true;
      // Listens, or first answers the notices that came while connecting, with this call's ticket.
      settle();
    },
    stop() {
      if (stopped) return;
      stopped = true;
      release();
      setState('closed');
    },
    respondTool(id, result) {
      answerTool(id, result);
    },
    say(text) {
      // After a hang-up a notice belongs to no call; the next call starts without it.
      if (stopped) return;
      notices.push(text);
      settle();
    },
    setMuted(value) {
      muted = value;
      if (muted) detector.reset();
    },
    levels: () => ({ mic: muted || busy() ? 0 : microphone?.level() ?? 0, voice: player?.level() ?? 0 }),
  };
}
