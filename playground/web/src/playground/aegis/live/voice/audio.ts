// Microphone capture as 16 kHz 16-bit mono chunks, and gap-free playback of the 24 kHz
// 16-bit chunks a voice model sends over a WebSocket. Providers that use WebRTC do not
// need this file: the browser carries their audio itself.

const MIC_WORKLET = `
class LpMic extends AudioWorkletProcessor {
  constructor(options) {
    super();
    // Input samples per output sample. Averaging each window is a cheap low-pass, which is
    // what going from 48 kHz down to 16 kHz needs for speech.
    this.step = Math.max(1, sampleRate / options.processorOptions.rate);
    this.size = options.processorOptions.chunk;
    this.out = new Int16Array(this.size);
    this.filled = 0;
    this.sum = 0;
    this.count = 0;
    this.due = 0;
  }
  process(inputs) {
    const input = inputs[0] && inputs[0][0];
    if (!input) return true;
    for (let index = 0; index < input.length; index++) {
      this.sum += input[index];
      this.count++;
      this.due++;
      if (this.due < this.step) continue;
      this.due -= this.step;
      const sample = Math.max(-1, Math.min(1, this.sum / this.count));
      this.sum = 0;
      this.count = 0;
      this.out[this.filled++] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
      if (this.filled === this.size) {
        this.port.postMessage(this.out.buffer, [this.out.buffer]);
        this.out = new Int16Array(this.size);
        this.filled = 0;
      }
    }
    return true;
  }
}
registerProcessor('lp-mic', LpMic);
`;

export interface Microphone {
  stop(): void;
  /** Loudness of the latest chunk, 0 to 1. */
  level(): number;
}

/**
 * Speech sits far below full scale, and a quiet room is not silent. This maps a root mean
 * square to a 0 to 1 loudness that moves visibly with speech and stays at zero for room noise.
 */
const loudness = (rms: number) => Math.min(1, Math.max(0, Math.sqrt(rms) - 0.06) * 2.2);
/** Root mean square of `samples`, each divided by `scale` first (0x8000 for 16-bit PCM). */
export function rmsOf(samples: ArrayLike<number>, scale: number): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (let index = 0; index < samples.length; index++) { const value = samples[index] / scale; sum += value * value; }
  return Math.sqrt(sum / samples.length);
}

export interface Meter {
  level(): number;
  close(): void;
}

/** Measures a stream the browser carries itself (a WebRTC microphone or remote track). */
export function openMeter(stream: MediaStream): Meter | null {
  if (typeof AudioContext === 'undefined') return null;
  try {
    const context = new AudioContext();
    const source = context.createMediaStreamSource(stream), analyser = context.createAnalyser();
    analyser.fftSize = 512;
    source.connect(analyser);
    const samples = new Float32Array(analyser.fftSize);
    return {
      level() {
        if (context.state === 'suspended') void context.resume();
        analyser.getFloatTimeDomainData(samples);
        return loudness(rmsOf(samples, 1));
      },
      close() { source.disconnect(); void context.close(); },
    };
  } catch {
    return null;
  }
}

/** Calls `onChunk` with 40 ms of 16 kHz PCM at a time. Echo cancellation is the browser's. */
export async function openMicrophone(onChunk: (pcm: Int16Array) => void, signal: AbortSignal): Promise<Microphone> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
  });
  let context: AudioContext | undefined;
  let source: MediaStreamAudioSourceNode | undefined;
  let node: AudioWorkletNode | undefined;
  const stop = () => {
    signal.removeEventListener('abort', stop);
    for (const track of stream.getTracks()) track.stop();
    if (node) node.port.onmessage = null;
    source?.disconnect();
    if (context && context.state !== 'closed') void context.close().catch(() => {});
  };
  signal.addEventListener('abort', stop, { once: true });
  try {
    signal.throwIfAborted();
    context = new AudioContext();
    const url = URL.createObjectURL(new Blob([MIC_WORKLET], { type: 'text/javascript' }));
    try { await context.audioWorklet.addModule(url); } finally { URL.revokeObjectURL(url); }
    signal.throwIfAborted();
    source = context.createMediaStreamSource(stream);
    node = new AudioWorkletNode(context, 'lp-mic', { numberOfInputs: 1, numberOfOutputs: 0, processorOptions: { rate: 16000, chunk: 640 } });
    let latest = 0, heardAt = 0;
    node.port.onmessage = event => {
      const pcm = new Int16Array(event.data as ArrayBuffer);
      latest = loudness(rmsOf(pcm, 0x8000));
      heardAt = performance.now();
      onChunk(pcm);
    };
    source.connect(node);
    if (context.state === 'suspended') await context.resume();
    signal.throwIfAborted();
    return { level: () => (performance.now() - heardAt < 200 ? latest : 0), stop };
  } catch (error) {
    stop();
    throw error;
  }
}

export interface Player {
  /** Queues a chunk right after the ones already queued. */
  enqueue(pcm: Int16Array): void;
  /** Drops everything not yet heard: the user spoke over the model. */
  flush(): void;
  readonly playing: boolean;
  /** Loudness of what is being heard right now, 0 to 1. */
  level(): number;
  close(): void;
}

/** Plays 16-bit mono chunks back to back. `onIdle` fires when the last queued chunk ends. */
export function openPlayer(rate: number, onIdle: () => void): Player {
  const context = new AudioContext({ sampleRate: rate });
  const gain = context.createGain(), analyser = context.createAnalyser();
  analyser.fftSize = 512;
  gain.connect(analyser);
  analyser.connect(context.destination);
  const samples = new Float32Array(analyser.fftSize);
  const active = new Set<AudioBufferSourceNode>();
  let next = 0;
  return {
    enqueue(pcm) {
      if (pcm.length === 0) return;
      if (context.state === 'suspended') void context.resume();
      const buffer = context.createBuffer(1, pcm.length, rate), channel = buffer.getChannelData(0);
      for (let index = 0; index < pcm.length; index++) channel[index] = pcm[index] / 0x8000;
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(gain);
      // A short lead keeps the first chunk from being clipped; later chunks butt up exactly.
      next = Math.max(next, context.currentTime + 0.03);
      source.start(next);
      next += buffer.duration;
      active.add(source);
      source.onended = () => { active.delete(source); if (active.size === 0) onIdle(); };
    },
    flush() {
      const had = active.size > 0;
      for (const source of active) { source.onended = null; try { source.stop(); } catch { /* already ended */ } }
      active.clear();
      next = 0;
      if (had) onIdle();
    },
    get playing() { return active.size > 0; },
    level() {
      if (active.size === 0) return 0;
      analyser.getFloatTimeDomainData(samples);
      return loudness(rmsOf(samples, 1));
    },
    close() { this.flush(); void context.close(); },
  };
}

export function base64FromPcm(pcm: Int16Array): string {
  const bytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  let text = '';
  for (let index = 0; index < bytes.length; index += 0x8000) text += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return btoa(text);
}

export function pcmFromBase64(data: string): Int16Array {
  const text = atob(data), bytes = new Uint8Array(text.length - (text.length % 2));
  for (let index = 0; index < bytes.length; index++) bytes[index] = text.charCodeAt(index);
  return new Int16Array(bytes.buffer);
}
