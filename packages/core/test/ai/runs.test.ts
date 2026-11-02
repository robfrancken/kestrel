import { AI_DELTA_MAX_BYTES, type AiRequest, type EventPayload } from '@suite/contracts';
import { describe, expect, it, vi } from 'vitest';

import { AI_TEXT_MAX_BYTES } from '#core/ai/http';
import { aiOf } from '#core/ai/state';
import { releaseOriginHooks } from '#core/runtime/lifecycle';
import { windowA, windowB } from '../runtime/fakes';
import { useAiCore } from './harness';
import { eventually, openaiChunk, openaiStream, useMockProvider, type Script } from './mock-provider';

// Completions (WP 5.16 PR 4, plan §3.4, review focus 5, AI-1, AI-2, AI-4): ai.complete sends exactly the context
// ai.context showed, once, and streams the answer as ai.delta events to the window that asked, then exactly one
// ai.finished. Cancel, a closed window, AI turned off and the provider removed each end a run, and the provider's
// request with it. Two runs per window, four in all.

const f = useAiCore();
const mock = useMockProvider();
const other = useMockProvider();

const ask = (overrides: Partial<AiRequest> = {}): AiRequest => ({
  providerId: null,
  task: 'generate',
  prompt: 'Orders placed this week',
  connectionId: null,
  database: null,
  schema: null,
  sql: null,
  error: null,
  plan: null,
  rows: null,
  ...overrides,
});

const answer = (texts: string[]): Script => ({
  headers: { 'content-type': 'text/event-stream' },
  chunks: openaiStream(texts),
});
const hanging: Script = { headers: { 'content-type': 'text/event-stream' }, chunks: [], hang: true };

async function aiOn(): Promise<string> {
  await f.app.ai.setEnabled({ enabled: true });
  const { id } = await f.app.ai.providers.save({
    provider: { kind: 'openaiCompatible', name: 'Local', baseUrl: `${mock.origin}/v1`, model: 'm1' },
  });
  return id;
}

/** Every ai.delta and ai.finished the window got. */
function listen() {
  const deltas: EventPayload<'ai.delta'>[] = [];
  const finished: EventPayload<'ai.finished'>[] = [];
  f.app.on('ai.delta', (delta) => deltas.push(delta));
  f.app.on('ai.finished', (done) => finished.push(done));
  return { deltas, finished, text: () => deltas.map((d) => d.text).join('') };
}

/** Sends a fresh context and resolves with its run id. */
async function start(request: AiRequest = ask()): Promise<string> {
  const { hash } = await f.app.ai.context({ request });
  return (await f.app.ai.complete({ contextHash: hash })).runId;
}

describe('completions', () => {
  it('sends the preview’s system and user text byte for byte, and streams the answer to the window', async () => {
    await aiOn();
    mock.respond = () => answer(['SELECT ', 'count(*) ', 'FROM orders;']);
    const events = listen();
    const preview = await f.app.ai.context({ request: ask() });
    const { runId } = await f.app.ai.complete({ contextHash: preview.hash });
    await eventually(() => events.finished.length === 1);
    const body = mock.requests.at(-1)!.json as {
      model: string;
      messages: { role: string; content: string }[];
    };
    expect(body.model).toBe('m1');
    expect(body.messages).toEqual([
      { role: 'system', content: preview.system },
      { role: 'user', content: preview.user },
    ]);
    expect(body).not.toHaveProperty('tools');
    expect(events.text()).toBe('SELECT count(*) FROM orders;');
    expect(events.deltas.every((d) => d.runId === runId)).toBe(true);
    expect(events.finished).toEqual([
      { runId, status: 'ok', error: null, usage: { inputTokens: 25, outputTokens: 15 }, truncated: false },
    ]);
  });

  it('batches small pieces, and splits a delta over AI_DELTA_MAX_BYTES', async () => {
    await aiOn();
    const big = 'é'.repeat(100 * 1024);
    mock.respond = () => answer([...Array.from({ length: 200 }, () => 'ab'), big]);
    const events = listen();
    await start();
    await eventually(() => events.finished.length === 1);
    expect(events.text()).toBe(`${'ab'.repeat(200)}${big}`);
    expect(events.deltas.length).toBeLessThan(50);
    for (const delta of events.deltas)
      expect(Buffer.byteLength(delta.text)).toBeLessThanOrEqual(AI_DELTA_MAX_BYTES);
  });

  it('exactly one finished per run, however it ends', async () => {
    await aiOn();
    const events = listen();
    const endings: Script[] = [
      answer(['ok']),
      { status: 401, chunks: [JSON.stringify({ error: { message: 'bad key' } })] },
      {
        status: 200,
        chunks: [openaiChunk({ error: { type: 'rate_limit_exceeded', message: 'slow down' } })],
      },
      {
        headers: { 'content-type': 'text/event-stream' },
        chunks: ['data: {"choices":[{"delta":{"content":"x"}}]}\n\n'],
      },
    ];
    for (const [at, ending] of endings.entries()) {
      mock.respond = () => ending;
      await start();
      await eventually(() => events.finished.length === at + 1);
    }
    mock.respond = () => hanging;
    const cancelled = await start();
    await eventually(() => mock.requests.length === endings.length + 1);
    await f.app.ai.cancel({ runId: cancelled });
    await eventually(() => events.finished.length === endings.length + 1);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(events.finished.map((done) => done.status)).toEqual([
      'ok',
      'error',
      'error',
      'error',
      'cancelled',
    ]);
    expect(new Set(events.finished.map((done) => done.runId)).size).toBe(endings.length + 1);
    expect(events.finished[1]!.error).toMatchObject({ code: 'AUTH_FAILED' });
    expect(events.finished[2]!.error).toMatchObject({ code: 'RATE_LIMITED' });
    expect(events.finished[3]!.error).toMatchObject({ code: 'IO_ERROR', message: 'The answer was cut off.' });
    await eventually(() => mock.requests.at(-1)!.aborted);
  });

  it('stops at 256 KiB of answer, finished with truncated', async () => {
    await aiOn();
    mock.respond = () => ({
      ...hanging,
      chunks: openaiStream(['x'.repeat(AI_TEXT_MAX_BYTES + 10)]).slice(0, 2),
    });
    const events = listen();
    await start();
    await eventually(() => events.finished.length === 1);
    expect(events.finished[0]).toMatchObject({ status: 'ok', truncated: true });
    expect(Buffer.byteLength(events.text())).toBeLessThanOrEqual(AI_TEXT_MAX_BYTES);
  });

  it('cancel refuses a run of another window, and an unknown one', async () => {
    await aiOn();
    mock.respond = () => hanging;
    const runId = await start();
    const service = aiOf(f.core.services);
    expect(() => service.cancel(runId, windowB)).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
    await expect(f.app.ai.cancel({ runId: 'nope' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await f.app.ai.cancel({ runId });
  });

  it('busy after 2 per window and 4 in all', async () => {
    await aiOn();
    mock.respond = () => hanging;
    const service = aiOf(f.core.services);
    const signal = new AbortController().signal;
    const send = async (origin: typeof windowA) =>
      service.complete((await service.context(ask(), origin, signal)).hash, origin);
    const first = await send(windowA);
    await send(windowA);
    await expect(send(windowA)).rejects.toEqual(expect.objectContaining({ data: { reason: 'busy' } }));
    await send(windowB);
    await send(windowB);
    await expect(send({ id: 'c3', windowId: 'c' })).rejects.toEqual(
      expect.objectContaining({ data: { reason: 'busy' } }),
    );
    // A refused send keeps its context: once a run ends, it goes.
    const kept = await service.context(ask({ prompt: 'kept' }), windowA, signal);
    expect(() => service.complete(kept.hash, windowA)).toThrow(
      expect.objectContaining({ data: { reason: 'busy' } }),
    );
    service.cancel(first.runId, windowA);
    expect(service.complete(kept.hash, windowA)).toMatchObject({ runId: expect.any(String) as string });
    // A closed window's runs end, and its contexts are forgotten.
    const forgotten = await service.context(ask({ prompt: 'forgotten' }), windowA, signal);
    await releaseOriginHooks(f.core.services, windowA);
    expect(() => service.complete(forgotten.hash, windowA)).toThrow(
      expect.objectContaining({ data: { reason: 'staleContext' } }),
    );
    await expect(send(windowA)).resolves.toMatchObject({ runId: expect.any(String) as string });
  });

  it('a closed window aborts its runs', async () => {
    await aiOn();
    mock.respond = () => hanging;
    const service = aiOf(f.core.services);
    const { hash } = await service.context(ask(), windowA, new AbortController().signal);
    service.complete(hash, windowA);
    await eventually(() => mock.requests.length === 1);
    await releaseOriginHooks(f.core.services, windowA);
    await eventually(() => mock.requests[0]!.aborted);
  });

  it('turning AI off mid-run cancels it, and removing the provider does too', async () => {
    const id = await aiOn();
    mock.respond = () => hanging;
    const events = listen();
    await start();
    await eventually(() => mock.requests.length === 1);
    await f.app.ai.setEnabled({ enabled: false });
    await eventually(() => events.finished.length === 1);
    expect(events.finished[0]).toMatchObject({ status: 'cancelled', error: null });
    await eventually(() => mock.requests[0]!.aborted);

    await f.app.ai.setEnabled({ enabled: true });
    await start();
    await eventually(() => mock.requests.length === 2);
    await f.app.ai.providers.remove({ id });
    await eventually(() => events.finished.length === 2);
    expect(events.finished[1]).toMatchObject({ status: 'cancelled' });
  });

  // Review of #485, M1 and L3: between complete and the send, a provider moved elsewhere, or AI turned off, ends the
  // run cancelled, and nothing is sent anywhere.
  it.each([
    [
      'its base URL changes',
      (service: ReturnType<typeof aiOf>, id: string) =>
        service.save({
          id,
          kind: 'openaiCompatible',
          name: 'Moved',
          baseUrl: `${other.origin}/v1`,
          model: 'm1',
        }),
    ],
    [
      'its kind changes',
      (service: ReturnType<typeof aiOf>, id: string) =>
        service.save({ id, kind: 'anthropic', name: 'Moved', baseUrl: `${mock.origin}/v1`, model: 'm1' }),
    ],
    ['AI is turned off', (service: ReturnType<typeof aiOf>) => service.setEnabled(false)],
  ])('in the same tick as complete, %s: cancelled, and nothing sent', async (_what, change) => {
    const id = await aiOn();
    mock.respond = () => answer(['should not be sent']);
    other.respond = () => answer(['should not be sent']);
    const service = aiOf(f.core.services);
    const finished: unknown[] = [];
    const toOrigin = f.core.services.events.toOrigin.bind(f.core.services.events);
    vi.spyOn(f.core.services.events, 'toOrigin').mockImplementation((origin, event, payload) => {
      if (event === 'ai.finished') finished.push(payload);
      toOrigin(origin, event, payload);
    });
    const { hash } = await service.context(ask(), windowA, new AbortController().signal);
    service.complete(hash, windowA);
    change(service, id);
    await eventually(() => finished.length === 1);
    expect(finished[0]).toMatchObject({ status: 'cancelled', error: null });
    expect(mock.requests).toEqual([]);
    expect(other.requests).toEqual([]);
  });

  it('complete refuses while AI is off, and a hash from a blocked preview', async () => {
    await aiOn();
    const { hash } = await f.app.ai.context({ request: ask() });
    await f.app.ai.setEnabled({ enabled: false });
    await expect(f.app.ai.complete({ contextHash: hash })).rejects.toMatchObject({
      code: 'UNSUPPORTED',
      data: { blocked: 'aiDisabled' },
    });
    const blocked = await f.app.ai.context({ request: ask() });
    expect(blocked.blocked).toBe('aiDisabled');
    await f.app.ai.setEnabled({ enabled: true });
    await expect(f.app.ai.complete({ contextHash: blocked.hash })).rejects.toMatchObject({
      data: { reason: 'staleContext' },
    });
    expect(mock.requests).toEqual([]);
  });
});
