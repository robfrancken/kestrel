import type { AiBlocked, AiProvider, AiProviderKind } from '@suite/contracts';

// Settings → AI's providers (WP 5.16 plan §3.1.2, §3.8 item 2): the presets Add offers, where a provider sends, what
// blocks it before anything is sent, and the model a provider's list suggests. The core checks the base URL again.

export type PresetId = 'anthropic' | 'openai' | 'ollama' | 'lmStudio' | 'other';

/** Add's presets (plan §3.1.2, Q1). Ollama and LM Studio use their OpenAI-compatible endpoints; Other is typed. */
export const PRESETS: readonly { id: PresetId; kind: AiProviderKind; baseUrl: string }[] = [
  { id: 'anthropic', kind: 'anthropic', baseUrl: 'https://api.anthropic.com' },
  { id: 'openai', kind: 'openaiCompatible', baseUrl: 'https://api.openai.com/v1' },
  { id: 'ollama', kind: 'openaiCompatible', baseUrl: 'http://localhost:11434/v1' },
  { id: 'lmStudio', kind: 'openaiCompatible', baseUrl: 'http://localhost:1234/v1' },
  { id: 'other', kind: 'openaiCompatible', baseUrl: '' },
];

/**
 * The host, with its port where the URL names one, that a provider's requests go to. A local provider reads
 * "Sent to localhost:11434", never "stays on this computer": another program on the computer receives the text (Q4).
 */
export function whereSent(provider: Pick<AiProvider, 'baseUrl'>): string {
  try {
    return new URL(provider.baseUrl).host;
  } catch {
    return provider.baseUrl;
  }
}

/** What the core blocks this provider's contexts for before sending anything (`AI_BLOCKED`), in the core's order. */
export function blockersOf(
  provider: Pick<AiProvider, 'kind' | 'hasKey' | 'model'>,
): Extract<AiBlocked, 'noKey' | 'noModel'>[] {
  return [
    ...(provider.kind === 'anthropic' && !provider.hasKey ? (['noKey'] as const) : []),
    ...(provider.model.trim() === '' ? (['noModel'] as const) : []),
  ];
}

/**
 * The model to fill in when the field is empty (Q2): no id is hard-coded, so the newest listed id containing `sonnet`
 * (lists put the newest first), else the first listed, else none until the user types one.
 */
export function suggestedModel(models: readonly string[]): string {
  return models.find((m) => m.includes('sonnet')) ?? models[0] ?? '';
}
