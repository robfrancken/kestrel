import { AI_MODELS_MAX, isSuiteError, type SuiteError } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { providerFetch } from '#core/ai/egress';
import { AI_ERROR_BODY_MAX_BYTES, AI_TEXT_MAX_BYTES, type ProviderCall } from '#core/ai/http';
import { pickModel } from '#core/ai/providers';
import { ANTHROPIC } from '#core/ai/providers/anthropic';
import { OPENAI } from '#core/ai/providers/openai';
import {
  anthropicEvent,
  anthropicStream,
  eventually,
  openaiChunk,
  openaiStream,
  useMockProvider,
  type MockProvider,
} from './mock-provider';

// The two provider kinds against a local mock provider (WP 5.16 PR 2, plan §3.1.4, review focus 5): each streams text
// and usage and cancels; each status maps to its code; a mid-stream error, the three timeouts, the 256 KiB text cap
// (which pings, comments and usage don't count toward), a 10 MiB error body read to 64 KiB, and a redirect each end
// the call with no request left open. The model list follows Anthropic's pages.

const KEY = 'sk-test-key-4f81c2d9';
const input = { model: 'm1', system: 'You write SQL.', user: 'Count the orders', maxTokens: 256 };
const fast = { headersMs: 1_000, idleMs: 1_000, totalMs: 5_000 };

const mock = useMockProvider();

function callTo(provider: MockProvider, path: string, overrides: Partial<ProviderCall> = {}): ProviderCall {
  return {
    baseUrl: `${provider.origin}${path}`,
    host: `127.0.0.1:${provider.port}`,
    key: KEY,
    fetch: providerFetch(provider.gate('p1'), 'p1'),
    signal: new AbortController().signal,
    timeouts: fast,
    ...overrides,
  };
}

async function failure(promise: Promise<unknown>): Promise<SuiteError> {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  if (!isSuiteError(error)) throw new Error(`expected a SuiteError, got ${String(error)}`);
  return error;
}

const KINDS = [
  {
    kind: 'anthropic',
    client: ANTHROPIC,
    base: '',
    completePath: '/v1/messages',
    stream: (texts: string[]) => anthropicStream(texts),
    ping: anthropicEvent('ping', {}),
    usageOnly: anthropicEvent('message_delta', { delta: {}, usage: { output_tokens: 9 } }),
    errorEvent: (type: string) =>
      anthropicEvent('error', { error: { type, message: `Stopped: ${type} ${KEY}` } }),
  },
  {
    kind: 'openaiCompatible',
    client: OPENAI,
    base: '/v1',
    completePath: '/v1/chat/completions',
    stream: (texts: string[]) => openaiStream(texts),
    ping: ': keep-alive\n\n',
    usageOnly: openaiChunk({ choices: [], usage: { prompt_tokens: 1, completion_tokens: 1 } }),
    errorEvent: (type: string) => openaiChunk({ error: { type, message: `Stopped: ${type} ${KEY}` } }),
  },
] as const;

describe.each(KINDS)('$kind', (kind) => {
  const complete = (call: ProviderCall, texts: string[] = []) =>
    kind.client.complete(call, input, (text) => texts.push(text));

  it('streams text and usage', async () => {
    mock.respond = () => ({ chunks: kind.stream(['SELECT ', 'count(*) ', 'FROM orders']) });
    const texts: string[] = [];
    const result = await complete(callTo(mock, kind.base), texts);
    expect(texts.join('')).toBe('SELECT count(*) FROM orders');
    expect(result).toEqual({ usage: { inputTokens: 25, outputTokens: 15 }, truncated: false });
    expect(mock.requests).toHaveLength(1);
    expect(mock.requests[0]).toMatchObject({ method: 'POST', path: kind.completePath });
    expect(mock.requests[0]?.json).not.toHaveProperty('tools');
    expect(mock.requests[0]?.json).not.toHaveProperty('tool_choice');
    expect(mock.requests[0]?.json).not.toHaveProperty('functions');
  });

  // Review of #485, M2: a key echoed in the answer is replaced, even split across events.
  it('replaces the key in the answer, also when it is split across events', async () => {
    mock.respond = () => ({
      chunks: kind.stream([`before ${KEY.slice(0, 7)}`, `${KEY.slice(7)} after `, KEY]),
    });
    const texts: string[] = [];
    await complete(callTo(mock, kind.base), texts);
    expect(texts.join('')).toBe('before [redacted] after [redacted]');
    for (const text of texts) expect(text).not.toContain(KEY.slice(0, 7));
  });

  // Review of #485, L2 (coordinator decision): an answer whose stream ends without its end marker was cut off.
  it('a stream that ends without its end marker is IO_ERROR, the answer cut off', async () => {
    const whole = kind.stream(['SELECT 1']);
    // Without [DONE], or without message_stop.
    mock.respond = () => ({ chunks: whole.slice(0, -1) });
    await expect(failure(complete(callTo(mock, kind.base)))).resolves.toMatchObject({
      code: 'IO_ERROR',
      message: 'The answer was cut off.',
    });
  });

  it('cancel aborts the request', async () => {
    mock.respond = () => ({
      chunks: kind.stream(['first']).slice(0, kind.kind === 'anthropic' ? 4 : 2),
      hang: true,
    });
    const controller = new AbortController();
    const call = callTo(mock, kind.base, { signal: controller.signal });
    const error = failure(kind.client.complete(call, input, () => controller.abort()));
    await expect(error).resolves.toMatchObject({ code: 'CANCELLED' });
    await eventually(() => mock.requests[0]?.aborted === true);
  });

  it.each([
    [401, 'AUTH_FAILED', false],
    [403, 'AUTH_FAILED', false],
    [404, 'NOT_FOUND', false],
    [400, 'INVALID_INPUT', false],
    [413, 'INVALID_INPUT', false],
    [422, 'INVALID_INPUT', false],
    [429, 'RATE_LIMITED', true],
    [503, 'IO_ERROR', true],
    [529, 'IO_ERROR', true],
    [500, 'IO_ERROR', true],
    [418, 'IO_ERROR', false],
  ] as const)('a %i maps to %s', async (status, code, retryable) => {
    mock.respond = () => ({
      status,
      headers: { 'content-type': 'application/json', 'retry-after': '30' },
      chunks: [JSON.stringify({ type: 'error', error: { type: 'x', message: `It failed for ${KEY}` } })],
    });
    const error = await failure(complete(callTo(mock, kind.base)));
    expect(error).toMatchObject({ code, retryable });
    expect(error.message).toContain(`127.0.0.1:${mock.port}`);
    expect(JSON.stringify(error)).not.toContain(KEY);
    if (status === 404) expect(error.message).toContain('m1');
    if (status === 400) expect(error.detail).toBe('It failed for [token]');
    if (status === 429) {
      const resetAt = Date.parse((error.data as { resetAt: string }).resetAt);
      expect(resetAt).toBeGreaterThan(Date.now() + 25_000);
    }
  });

  it.each([
    ['rate_limit_error', 'RATE_LIMITED'],
    ['overloaded_error', 'IO_ERROR'],
    ['authentication_error', 'AUTH_FAILED'],
    ['invalid_request_error', 'INVALID_INPUT'],
    ['api_error', 'IO_ERROR'],
  ] as const)('a mid-stream %s event ends with %s, its message scrubbed', async (type, code) => {
    const texts: string[] = [];
    mock.respond = () => ({ chunks: [...kind.stream(['partial']).slice(0, -3), kind.errorEvent(type)] });
    const error = await failure(complete(callTo(mock, kind.base), texts));
    expect(error.code).toBe(code);
    expect(texts.join('')).toBe('partial');
    expect(JSON.stringify(error)).not.toContain(KEY);
  });

  it('no headers in time ends with TIMEOUT, and the request is closed', async () => {
    mock.respond = () => ({ headersDelayMs: 2_000, chunks: kind.stream(['late']) });
    const call = callTo(mock, kind.base, { timeouts: { ...fast, headersMs: 100 } });
    await expect(failure(complete(call))).resolves.toMatchObject({ code: 'TIMEOUT', retryable: true });
    await eventually(() => mock.requests[0]?.aborted === true);
  });

  it('a stream that stalls ends with TIMEOUT, and the request is closed', async () => {
    const [first, ...rest] = kind.stream(['a', 'b']);
    mock.respond = () => ({ chunks: [first ?? '', { delayMs: 2_000 }, ...rest] });
    const call = callTo(mock, kind.base, { timeouts: { ...fast, idleMs: 100 } });
    await expect(failure(complete(call))).resolves.toMatchObject({ code: 'TIMEOUT' });
    await eventually(() => mock.requests[0]?.aborted === true);
  });

  it('a stream that never ends ends with TIMEOUT once the whole call takes too long', async () => {
    const drip = Array.from({ length: 200 }, () => ({ delayMs: 20, text: kind.ping }));
    mock.respond = () => ({ chunks: [kind.stream(['a'])[0] ?? '', ...drip] });
    const call = callTo(mock, kind.base, { timeouts: { headersMs: 1_000, idleMs: 200, totalMs: 300 } });
    await expect(failure(complete(call))).resolves.toMatchObject({ code: 'TIMEOUT' });
    await eventually(() => mock.requests[0]?.aborted === true);
  });

  it('256 KiB of text stops the stream with truncated', async () => {
    const piece = 'x'.repeat(1024);
    mock.respond = () => ({ chunks: kind.stream(Array.from({ length: 300 }, () => piece)) });
    const texts: string[] = [];
    const result = await complete(callTo(mock, kind.base), texts);
    expect(result.truncated).toBe(true);
    expect(texts.join('').length).toBe(AI_TEXT_MAX_BYTES);
  });

  it('pings, comments and usage events don’t count toward the 256 KiB', async () => {
    const piece = 'y'.repeat(1024);
    const noise = `${kind.ping}: comment\n\n${kind.usageOnly}`.repeat(40);
    const [head = '', ...stream] = kind.stream(Array.from({ length: 200 }, () => piece));
    mock.respond = () => ({ chunks: [head, ...Array.from({ length: 20 }, () => noise), ...stream] });
    const texts: string[] = [];
    const result = await complete(callTo(mock, kind.base), texts);
    expect(result.truncated).toBe(false);
    expect(texts.join('').length).toBe(200 * 1024);
  });

  it('a 10 MiB error body is read to 64 KiB and the rest cancelled', async () => {
    const block = 'z'.repeat(64 * 1024);
    mock.respond = () => ({
      status: 500,
      headers: { 'content-type': 'application/json' },
      chunks: Array.from({ length: 160 }, () => block),
    });
    const error = await failure(complete(callTo(mock, kind.base)));
    expect(error.code).toBe('IO_ERROR');
    expect(error.message).toContain('(500)');
    await eventually(() => mock.requests[0]?.aborted === true);
    expect(AI_ERROR_BODY_MAX_BYTES).toBe(64 * 1024);
  });

  it('a key too short for hostMessage to scrub takes the provider’s message out of the error', async () => {
    mock.respond = () => ({
      status: 400,
      headers: { 'content-type': 'application/json' },
      chunks: [JSON.stringify({ error: { message: 'bad key k3y!' } })],
    });
    const error = await failure(complete(callTo(mock, kind.base, { key: 'k3y!' })));
    expect(error.code).toBe('INVALID_INPUT');
    expect(error.detail).toBeUndefined();
    expect(JSON.stringify(error)).not.toContain('k3y!');
  });

  it('a 302 ends with IO_ERROR and the mock provider gets one request', async () => {
    mock.respond = () => ({ status: 302, headers: { location: `${mock.origin}/elsewhere` } });
    const error = await failure(complete(callTo(mock, kind.base)));
    expect(error).toMatchObject({ code: 'IO_ERROR', message: '127.0.0.1 answered with a redirect' });
    expect(mock.requests).toHaveLength(1);
  });

  it('a 404 while listing models is NOT_FOUND, for the caller to read as “lists none”', async () => {
    mock.respond = () => ({ status: 404, headers: { 'content-type': 'application/json' }, chunks: ['{}'] });
    await expect(failure(kind.client.listModels(callTo(mock, kind.base)))).resolves.toMatchObject({
      code: 'NOT_FOUND',
    });
  });
});

describe('the requests each kind sends', () => {
  it('anthropic: x-api-key, the API version, and the Messages body', async () => {
    mock.respond = () => ({ chunks: anthropicStream(['ok']) });
    await ANTHROPIC.complete(callTo(mock, ''), input, () => undefined);
    const [request] = mock.requests;
    expect(request?.headers).toMatchObject({
      'x-api-key': KEY,
      'anthropic-version': '2023-06-01',
      'content-type': 'application/json',
    });
    expect(request?.headers.authorization).toBeUndefined();
    expect(request?.json).toEqual({
      model: 'm1',
      max_tokens: 256,
      system: 'You write SQL.',
      messages: [{ role: 'user', content: 'Count the orders' }],
      stream: true,
    });
  });

  it('openaiCompatible: a bearer key only when there is one, and the Chat Completions body', async () => {
    mock.respond = () => ({ chunks: openaiStream(['ok']) });
    await OPENAI.complete(callTo(mock, '/v1'), input, () => undefined);
    await OPENAI.complete(callTo(mock, '/v1', { key: null }), input, () => undefined);
    const [withKey, without] = mock.requests;
    expect(withKey?.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(without?.headers.authorization).toBeUndefined();
    expect(withKey?.json).toEqual({
      model: 'm1',
      messages: [
        { role: 'system', content: 'You write SQL.' },
        { role: 'user', content: 'Count the orders' },
      ],
      stream: true,
      stream_options: { include_usage: true },
      max_tokens: 256,
    });
  });

  it('openaiCompatible: OpenAI’s own API takes max_completion_tokens, which its reasoning models need', async () => {
    let sent: unknown = null;
    const fetch = (_url: string, init: RequestInit) => {
      sent = JSON.parse(init.body as string);
      return Promise.resolve(new Response(openaiStream(['ok']).join(''), { status: 200 }));
    };
    const call = {
      ...callTo(mock, '/v1'),
      baseUrl: 'https://api.openai.com/v1',
      host: 'api.openai.com',
      fetch,
    };
    await OPENAI.complete(call, input, () => undefined);
    expect(sent).toMatchObject({ max_completion_tokens: 256 });
    expect(sent).not.toHaveProperty('max_tokens');
  });

  it('openaiCompatible: no usage chunk gives no usage', async () => {
    mock.respond = () => ({ chunks: openaiStream(['ok'], null) });
    await expect(OPENAI.complete(callTo(mock, '/v1'), input, () => undefined)).resolves.toEqual({
      usage: null,
      truncated: false,
    });
  });
});

describe('listing models', () => {
  it('anthropic follows has_more and last_id, at most 5 pages, newest first as listed', async () => {
    mock.respond = (request) => {
      const after = new URL(request.path, mock.origin).searchParams.get('after_id');
      const page = after === null ? 0 : Number(after.split('-').at(-1)) + 1;
      return {
        headers: { 'content-type': 'application/json' },
        chunks: [
          JSON.stringify({ data: [{ id: `claude-${page}` }], has_more: true, last_id: `claude-${page}` }),
        ],
      };
    };
    await expect(ANTHROPIC.listModels(callTo(mock, ''))).resolves.toEqual([
      'claude-0',
      'claude-1',
      'claude-2',
      'claude-3',
      'claude-4',
    ]);
    expect(mock.requests.map((r) => r.path)).toEqual([
      '/v1/models?limit=1000',
      '/v1/models?limit=1000&after_id=claude-0',
      '/v1/models?limit=1000&after_id=claude-1',
      '/v1/models?limit=1000&after_id=claude-2',
      '/v1/models?limit=1000&after_id=claude-3',
    ]);
    expect(mock.requests[0]?.headers).toMatchObject({ 'x-api-key': KEY, 'anthropic-version': '2023-06-01' });
  });

  it('anthropic reads a page of 700,000 entries without overflowing, and stops at AI_MODELS_MAX', async () => {
    mock.respond = () => ({
      headers: { 'content-type': 'application/json' },
      chunks: [
        JSON.stringify({
          data: Array.from({ length: 700_000 }, () => ({ id: 'm' })),
          has_more: true,
          last_id: 'm',
        }),
      ],
    });
    // About 8 MB: the 1 s timeouts of the other cases are too short for it on a busy machine.
    const roomy = { headersMs: 30_000, idleMs: 30_000, totalMs: 60_000 };
    const listed = await ANTHROPIC.listModels(callTo(mock, '', { timeouts: roomy }));
    expect(listed).toHaveLength(AI_MODELS_MAX);
    // Full after the first page: no second one is asked for.
    expect(mock.requests).toHaveLength(1);
  }, 60_000);

  it('anthropic collects AI_MODELS_MAX across pages, and asks for no page after', async () => {
    mock.respond = (request) => {
      const after = new URL(request.path, mock.origin).searchParams.get('after_id');
      const page = after === null ? 0 : Number(after.split('-').at(-1)) + 1;
      const data = Array.from({ length: 300 }, (_, at) => ({ id: `claude-${page}-${at}` }));
      return {
        headers: { 'content-type': 'application/json' },
        chunks: [JSON.stringify({ data, has_more: true, last_id: `claude-${page}` })],
      };
    };
    const listed = await ANTHROPIC.listModels(callTo(mock, ''));
    expect(listed).toHaveLength(AI_MODELS_MAX);
    expect(listed.at(-1)).toBe(`claude-1-${AI_MODELS_MAX - 301}`);
    expect(mock.requests).toHaveLength(2);
  });

  it('openaiCompatible lists data[].id, newest created first when every entry says, and skips what isn’t a name', async () => {
    mock.respond = () => ({
      headers: { 'content-type': 'application/json' },
      chunks: [
        JSON.stringify({
          data: [
            { id: 'old', created: 1 },
            { id: 'new', created: 3 },
            { id: 42, created: 4 },
            { id: 'x'.repeat(201), created: 5 },
            { id: 'mid', created: 2 },
          ],
        }),
      ],
    });
    await expect(OPENAI.listModels(callTo(mock, '/v1'))).resolves.toEqual(['new', 'mid', 'old']);
    expect(mock.requests[0]?.path).toBe('/v1/models');
  });

  it('openaiCompatible keeps the listed order when an entry has no created', async () => {
    mock.respond = () => ({
      headers: { 'content-type': 'application/json' },
      chunks: [JSON.stringify({ data: [{ id: 'b', created: 1 }, { id: 'a' }, { id: 'c', created: 9 }] })],
    });
    await expect(OPENAI.listModels(callTo(mock, '/v1'))).resolves.toEqual(['b', 'a', 'c']);
  });

  it('a new provider’s model is the newest listed id containing sonnet, else the first listed', () => {
    expect(pickModel(['claude-opus-5', 'claude-sonnet-5-5', 'claude-sonnet-4-5', 'claude-haiku'])).toBe(
      'claude-sonnet-5-5',
    );
    expect(pickModel(['gpt-5', 'gpt-4.1'])).toBe('gpt-5');
    expect(pickModel([])).toBe('');
  });
});
