import { AI_MODEL_MAX_BYTES, AI_MODELS_MAX, isSuiteError, suiteError, type AiUsage } from '@suite/contracts';

import { networkError, parseJson, readText } from '../egress/http';
import { REDACTED } from '../util/redact';
import { providerError, streamError } from './errors';
import { parseSse, type SseEvent } from './sse';

// One call to an AI provider (WP 5.16, plan §3.1.4): the time limits, the answer's caps and the errors both provider
// kinds share. A call has 120 s to get headers (local models load slowly), then a chunk at least every 60 s, and 300 s
// in all; each is TIMEOUT. An answer stops at 256 KiB of text, counting only the text: pings, comments and usage are
// bounded by the parser's 8 MiB. An error body is read to 64 KiB, the rest cancelled unread. Every way a call ends
// closes its request.

/** The most answer text one completion passes on. */
export const AI_TEXT_MAX_BYTES = 256 * 1024;
/** The most of an error answer read. */
export const AI_ERROR_BODY_MAX_BYTES = 64 * 1024;

export interface AiTimeouts {
  headersMs: number;
  /** Between chunks, once the headers are in. */
  idleMs: number;
  totalMs: number;
}

export const AI_TIMEOUTS: AiTimeouts = { headersMs: 120_000, idleMs: 60_000, totalMs: 300_000 };

export interface ProviderCall {
  /** As saved: no trailing `/`. */
  baseUrl: string;
  /** Host and port, for messages. */
  host: string;
  key: string | null;
  /** gate.fetch under the provider's own rule, no redirects (egress.ts providerFetch). */
  fetch(url: string, init: RequestInit): Promise<Response>;
  signal: AbortSignal;
  /** AI_TIMEOUTS unless a test sets them. */
  timeouts?: AiTimeouts;
}

export interface CompletionInput {
  model: string;
  system: string;
  user: string;
  maxTokens: number;
}

export interface CompletionResult {
  usage: AiUsage | null;
  /** The answer passed AI_TEXT_MAX_BYTES, so the stream was stopped. */
  truncated: boolean;
}

/** What one event of a provider's stream means. */
export interface StreamStep {
  text?: string;
  inputTokens?: number;
  outputTokens?: number;
  /** The provider's `error` object, sent in the middle of the stream. */
  error?: unknown;
  /** The answer is complete. */
  done?: boolean;
}

export interface ProviderClient {
  complete(
    call: ProviderCall,
    input: CompletionInput,
    onText: (text: string) => void,
  ): Promise<CompletionResult>;
  /** Newest first where the provider says; a provider that lists none answers NOT_FOUND (404). */
  listModels(call: ProviderCall): Promise<string[]>;
}

interface Watch {
  signal: AbortSignal;
  /** Headers or a chunk came in: the idle limit starts again. */
  kick(): void;
}

/** Runs `work` under the call's time limits, and turns whatever ends it into a SuiteError. */
async function guarded<T>(call: ProviderCall, work: (watch: Watch) => Promise<T>): Promise<T> {
  const limits = call.timeouts ?? AI_TIMEOUTS;
  const timer = new AbortController();
  let timedOut = false;
  const fire = () => {
    timedOut = true;
    timer.abort();
  };
  const total = setTimeout(fire, limits.totalMs);
  let phase = setTimeout(fire, limits.headersMs);
  const watch: Watch = {
    signal: AbortSignal.any([call.signal, timer.signal]),
    kick() {
      clearTimeout(phase);
      phase = setTimeout(fire, limits.idleMs);
    },
  };
  try {
    return await work(watch);
  } catch (error) {
    if (timedOut) throw suiteError('TIMEOUT', `${call.host} didn't answer in time`, { retryable: true });
    if (call.signal.aborted) throw suiteError('CANCELLED', 'The request was cancelled');
    if (isSuiteError(error)) throw error;
    throw networkError(error, call.host, call.baseUrl);
  } finally {
    clearTimeout(total);
    clearTimeout(phase);
  }
}

/** The answer with each chunk of its body kicking the idle limit. */
function kicking(response: Response, watch: Watch): Response {
  if (response.body === null) return response;
  const body = response.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        watch.kick();
        controller.enqueue(chunk);
      },
    }),
  );
  return new Response(body, { status: response.status, headers: response.headers });
}

/** Sends the request; a 2xx answer comes back, anything else is thrown as the provider's error. */
async function send(
  call: ProviderCall,
  watch: Watch,
  url: string,
  init: RequestInit,
  model: string,
): Promise<Response> {
  const response = kicking(await call.fetch(url, { ...init, signal: watch.signal }), watch);
  watch.kick();
  if (response.ok) return response;
  const text = await readText(response, call.host, AI_ERROR_BODY_MAX_BYTES).catch(() => '');
  throw providerError(
    { host: call.host, status: response.status, headers: response.headers, body: parseJson(text) },
    call.key,
    model,
  );
}

/** A GET of JSON: the parsed answer, or null when it isn't JSON. */
export function getJson(call: ProviderCall, url: string, headers: Record<string, string>): Promise<unknown> {
  return guarded(call, async (watch) => {
    const response = await send(call, watch, url, { method: 'GET', headers }, '');
    return parseJson(await readText(response, call.host));
  });
}

/** `text` cut to at most `max` UTF-8 bytes, on a character boundary. */
function cutToBytes(text: string, max: number): string {
  let bytes = 0;
  let end = 0;
  for (const char of text) {
    bytes += Buffer.byteLength(char);
    if (bytes > max) break;
    end += char.length;
  }
  return text.slice(0, end);
}

const count = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined;

/** A token count from a provider's usage object, or undefined. */
export const tokens = (usage: unknown, field: string): number | undefined =>
  count((usage as Record<string, unknown> | null | undefined)?.[field]);

/** The shortest key the answer is scrubbed of: shorter, replacing it would garble the text more than it hides. */
const KEY_SCRUB_MIN = 4;

/**
 * The answer's text with `key` replaced by [redacted] (review of #485). A tail that could be the start of the key (up
 * to `key.length - 1` characters) is held back until the next piece, so a key split across events is still caught;
 * other text goes at once. `end` lets a held tail go, as [redacted] when it is long enough to be part of the key; a
 * stream that fails never calls it, so a held tail is dropped. A key is printable ASCII, so no tail splits a character.
 */
export function keyScrubber(key: string | null): { push(text: string): string; end(): string } {
  if (key === null || key.length < KEY_SCRUB_MIN) return { push: (text) => text, end: () => '' };
  let held = '';
  return {
    push(text) {
      const joined = (held + text).replaceAll(key, REDACTED);
      let cut = joined.length;
      for (let at = Math.max(0, joined.length - (key.length - 1)); at < joined.length; at++)
        if (joined.charCodeAt(at) === key.charCodeAt(0) && key.startsWith(joined.slice(at))) {
          cut = at;
          break;
        }
      held = joined.slice(cut);
      return joined.slice(0, cut);
    },
    end() {
      const rest = held;
      held = '';
      return rest.length >= KEY_SCRUB_MIN ? REDACTED : rest;
    },
  };
}

/**
 * POSTs `body` and streams the answer: text to `onText`, with the key scrubbed out, until it's done or passes
 * AI_TEXT_MAX_BYTES. A stream that ends before the provider said it was done was cut off: IO_ERROR.
 */
export function streamCompletion(
  call: ProviderCall,
  request: { url: string; headers: Record<string, string>; body: unknown; model: string },
  read: (event: SseEvent) => StreamStep,
  onText: (text: string) => void,
): Promise<CompletionResult> {
  return guarded(call, async (watch) => {
    const init = { method: 'POST', headers: request.headers, body: JSON.stringify(request.body) };
    const response = await send(call, watch, request.url, init, request.model);
    const scrub = keyScrubber(call.key);
    const emit = (text: string): void => {
      if (text !== '') onText(text);
    };
    let bytes = 0;
    let truncated = false;
    let done = false;
    let inputTokens: number | undefined;
    let outputTokens: number | undefined;
    if (response.body !== null)
      for await (const event of parseSse(response.body, watch.signal)) {
        const step = read(event);
        if (step.error !== undefined) throw streamError(call.host, step.error, call.key);
        inputTokens = step.inputTokens ?? inputTokens;
        outputTokens = step.outputTokens ?? outputTokens;
        if (step.text) {
          const size = Buffer.byteLength(step.text);
          if (bytes + size > AI_TEXT_MAX_BYTES) {
            emit(scrub.push(cutToBytes(step.text, AI_TEXT_MAX_BYTES - bytes)));
            truncated = true;
            break;
          }
          bytes += size;
          emit(scrub.push(step.text));
        }
        if (step.done) {
          done = true;
          break;
        }
      }
    if (!done && !truncated)
      throw suiteError('IO_ERROR', 'The answer was cut off.', {
        detail: `${call.host} ended the stream early`,
        retryable: true,
      });
    emit(scrub.end());
    const usage =
      inputTokens === undefined && outputTokens === undefined
        ? null
        : { inputTokens: inputTokens ?? 0, outputTokens: outputTokens ?? 0 };
    return { usage, truncated };
  });
}

/** The model names in `ids` a provider listed: names only, each short enough, at most AI_MODELS_MAX. */
export function modelNames(ids: readonly unknown[]): string[] {
  return ids
    .filter(
      (id): id is string =>
        typeof id === 'string' && id !== '' && Buffer.byteLength(id) <= AI_MODEL_MAX_BYTES,
    )
    .slice(0, AI_MODELS_MAX);
}
