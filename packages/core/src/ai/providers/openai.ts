import { parseJson } from '#core/egress/http';
import { getJson, modelNames, streamCompletion, tokens, type ProviderClient, type StreamStep } from '../http';
import type { SseEvent } from '../sse';

// OpenAI-compatible Chat Completions (WP 5.16, plan §3.1.4): OpenAI, OpenRouter, and Ollama's and LM Studio's
// OpenAI-compatible endpoints. A bearer key only when there is one; a system and a user message, streamed, with the
// usage in the last chunk. No tools are ever sent.

type Fields = Record<string, unknown>;

const headers = (key: string | null): Record<string, string> => ({
  'content-type': 'application/json',
  ...(key === null ? {} : { authorization: `Bearer ${key}` }),
});

/**
 * OpenAI's own API takes `max_completion_tokens`: it has deprecated `max_tokens`, which its reasoning models refuse.
 * Other OpenAI-compatible servers document `max_tokens` (Ollama lists no other), so they get that (checked 2026-10-29).
 */
const tokenLimitField = (baseUrl: string): string =>
  new URL(baseUrl).hostname === 'api.openai.com' ? 'max_completion_tokens' : 'max_tokens';

/** `data: [DONE]` ends it; a chunk carries text in choices[0].delta.content, usage in the last, or an `error`. */
function read(event: SseEvent): StreamStep {
  if (event.data.trim() === '[DONE]') return { done: true };
  const data = parseJson(event.data) as Fields | null;
  if (data === null || typeof data !== 'object') return {};
  if (data.error !== undefined && data.error !== null) return { error: data.error };
  const choice = Array.isArray(data.choices) ? (data.choices[0] as Fields | undefined) : undefined;
  const content = (choice?.delta as Fields | undefined)?.content;
  return {
    ...(typeof content === 'string' ? { text: content } : {}),
    inputTokens: tokens(data.usage, 'prompt_tokens'),
    outputTokens: tokens(data.usage, 'completion_tokens'),
  };
}

export const OPENAI: ProviderClient = {
  complete: (call, input, onText) =>
    streamCompletion(
      call,
      {
        url: `${call.baseUrl}/chat/completions`,
        headers: headers(call.key),
        body: {
          model: input.model,
          messages: [
            { role: 'system', content: input.system },
            { role: 'user', content: input.user },
          ],
          stream: true,
          stream_options: { include_usage: true },
          [tokenLimitField(call.baseUrl)]: input.maxTokens,
        },
        model: input.model,
      },
      read,
      onText,
    ),

  // Newest first when every model says when it was created; otherwise as listed.
  async listModels(call) {
    const body = (await getJson(call, `${call.baseUrl}/models`, headers(call.key))) as Fields | null;
    const data = (Array.isArray(body?.data) ? (body.data as unknown[]) : []).filter(
      (model): model is Fields =>
        model !== null && typeof model === 'object' && modelNames([(model as Fields).id]).length === 1,
    );
    const dated = data.every((model) => typeof model.created === 'number');
    const ordered = dated ? [...data].sort((a, b) => (b.created as number) - (a.created as number)) : data;
    return modelNames(ordered.map((model) => model.id));
  },
};
