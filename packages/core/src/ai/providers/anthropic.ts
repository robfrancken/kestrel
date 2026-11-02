import { AI_MODELS_MAX } from '@suite/contracts';

import { parseJson } from '#core/egress/http';
import { getJson, modelNames, streamCompletion, tokens, type ProviderClient, type StreamStep } from '../http';
import type { SseEvent } from '../sse';

// Anthropic's Messages API (WP 5.16, plan §3.1.4; checked against platform.claude.com's docs on 2026-10-29): the key
// in `x-api-key`, the API version in `anthropic-version`, one user message, streamed. No tools are ever sent.

const API_VERSION = '2023-06-01';
/** The most pages of models read; 1,000 a page. */
const MODEL_PAGES = 5;

const headers = (key: string | null): Record<string, string> => ({
  'content-type': 'application/json',
  'anthropic-version': API_VERSION,
  ...(key === null ? {} : { 'x-api-key': key }),
});

type Fields = Record<string, unknown>;

/**
 * message_start carries the input tokens, message_delta the output tokens so far, content_block_delta the text; a
 * ping, a thinking or tool delta, and anything new are nothing.
 */
function read(event: SseEvent): StreamStep {
  const data = parseJson(event.data) as Fields | null;
  switch (data?.type ?? event.event) {
    case 'content_block_delta': {
      const delta = data?.delta as Fields | undefined;
      return delta?.type === 'text_delta' && typeof delta.text === 'string' ? { text: delta.text } : {};
    }
    case 'message_start': {
      const usage = (data?.message as Fields | undefined)?.usage;
      return { inputTokens: tokens(usage, 'input_tokens'), outputTokens: tokens(usage, 'output_tokens') };
    }
    case 'message_delta':
      return {
        inputTokens: tokens(data?.usage, 'input_tokens'),
        outputTokens: tokens(data?.usage, 'output_tokens'),
      };
    case 'message_stop':
      return { done: true };
    case 'error':
      return { error: data?.error ?? null };
    default:
      return {};
  }
}

export const ANTHROPIC: ProviderClient = {
  complete: (call, input, onText) =>
    streamCompletion(
      call,
      {
        url: `${call.baseUrl}/v1/messages`,
        headers: headers(call.key),
        body: {
          model: input.model,
          max_tokens: input.maxTokens,
          system: input.system,
          messages: [{ role: 'user', content: input.user }],
          stream: true,
        },
        model: input.model,
      },
      read,
      onText,
    ),

  // Newest first, as Anthropic lists them, following has_more and last_id.
  async listModels(call) {
    const names: string[] = [];
    let after: string | null = null;
    for (let page = 0; page < MODEL_PAGES && names.length < AI_MODELS_MAX; page++) {
      const query: string = after === null ? '' : `&after_id=${encodeURIComponent(after)}`;
      const body = (await getJson(
        call,
        `${call.baseUrl}/v1/models?limit=1000${query}`,
        headers(call.key),
      )) as Fields | null;
      const data = Array.isArray(body?.data) ? (body.data as Fields[]) : [];
      // One at a time: a page may list far more than a call's arguments can hold (review of #468).
      for (const name of modelNames(data.map((model) => model?.id))) {
        if (names.length === AI_MODELS_MAX) break;
        names.push(name);
      }
      if (body?.has_more !== true || typeof body.last_id !== 'string') break;
      after = body.last_id;
    }
    return names;
  },
};
