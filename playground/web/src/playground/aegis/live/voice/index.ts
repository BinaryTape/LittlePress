// The voice adapters the page can offer. An adapter joins by adding one line here.
import { openMeter, openMicrophone, openPlayer } from './audio';
import { createDeepSeekVoiceWithDeps } from './deepseek';
import { createGeminiVoice } from './gemini';
import { createOpenAiVoiceWithDeps } from './openai';
import type { CreateVoiceSession, VoiceProvider } from './types';

export const providers: Partial<Record<VoiceProvider, CreateVoiceSession>> = {
  openai: options => createOpenAiVoiceWithDeps(options, { openMeter }),
  gemini: createGeminiVoice,
  deepseek: options => createDeepSeekVoiceWithDeps(options, { openMicrophone, openPlayer, fetch: (...args) => fetch(...args) }),
};
export const providerNames: Record<VoiceProvider, string> = { openai: 'OpenAI Realtime', gemini: 'Gemini Live', deepseek: 'DeepSeek' };
