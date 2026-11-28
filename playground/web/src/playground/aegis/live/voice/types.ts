// The one interface the page knows about a voice model. Each provider has an adapter that
// connects the browser to it directly with a one-time token from our server; the page
// never sees provider messages.

export type VoiceProvider = 'openai' | 'gemini' | 'deepseek';
export type VoiceState = 'idle' | 'connecting' | 'listening' | 'speaking' | 'closed' | 'error';

/**
 * What `POST /api/voice-token` returns. `endpoint` is where OpenAI expects the SDP offer, and
 * for DeepSeek the base of the call's `/hear`, `/reply` and `/speech` requests.
 */
export interface VoiceToken {
  provider: VoiceProvider;
  token: string;
  model: string;
  expires_at: string;
  endpoint?: string;
}

export interface ToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
  /**
   * What the user said in the turn that produced this call, when the adapter knows it (DeepSeek,
   * whose calls may come up to a minute after the words were heard). Absent for realtime models.
   */
  transcript?: string;
}

export interface VoiceCallbacks {
  onState(state: VoiceState, detail?: string): void;
  /** The model wants a tool. Answer with `respondTool(call.id, …)`; do it at once. */
  onToolCall(call: ToolCall): void;
  /** The user spoke over the model and the provider dropped calls that had no answer yet. */
  onToolCallCancelled?(ids: string[]): void;
  /** Running text of what was heard and said. `final` closes the current line. */
  onTranscript?(role: 'user' | 'assistant', text: string, final: boolean): void;
}

export interface VoiceSession {
  readonly provider: VoiceProvider;
  /** Asks for the microphone and connects. Call it from a click. */
  start(): Promise<void>;
  stop(): void;
  respondTool(id: string, result: Record<string, unknown>): void;
  /**
   * Hands the model a notice to talk about ("[UI] …" or "[Agent] …"). The adapter keeps a
   * queue and delivers a notice only while the model is neither speaking nor answering.
   */
  say(text: string): void;
  setMuted(muted: boolean): void;
  /**
   * How loud the microphone and the model's voice are right now, each from 0 to 1, for a
   * level display. Zero when there is nothing to measure (not started, muted, no audio API).
   */
  levels(): VoiceLevels;
}

export interface VoiceLevels {
  mic: number;
  voice: number;
}

/**
 * Called on start and again whenever the adapter reconnects. `resume` is the provider's
 * handle for the conversation so far, for providers that only resume a conversation when
 * the handle is locked into the token itself (Gemini).
 */
export type FetchToken = (provider: VoiceProvider, options?: { resume?: string }) => Promise<VoiceToken>;
export type CreateVoiceSession = (options: { fetchToken: FetchToken; callbacks: VoiceCallbacks }) => VoiceSession;
