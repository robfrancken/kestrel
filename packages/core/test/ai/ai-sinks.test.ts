import { describe, expect, it } from 'vitest';

import { aiOf } from '#core/ai/state';
import { runtimeInternals } from '#core/runtime/internals';
import { column, request, table, useContextCore } from './context-fixtures';
import type { AiCore } from './harness';
import {
  anthropicEvent,
  anthropicStream,
  eventually,
  openaiStream,
  useMockProvider,
  type Script,
} from './mock-provider';

// AI-3, review focus 1 (WP 5.16 PR 2): a canary key goes into main's secret storage and to the provider, and nowhere
// else, even when the provider echoes it back in an error body, a rate-limit answer or a model's name. No log line, no
// message to the renderer (answers, errors and events), no runtime debug state, no ledger row, no diagnostics export
// and no byte of the app store holds it. A canary row value and a canary column comment (PR 3) go into the context the
// user is shown, and so to the renderer, and into no other sink: no log line, debug state, ledger row, diagnostics
// export, history entry or byte of the app store. PR 4 sends them to the provider.

const CANARY = 'sk-ant-api03-canary-5b9e0f21d7';
const ROW_CANARY = 'row-canary-7c41e9a0b2';
const COMMENT_CANARY = 'comment-canary-3d82f6c5e1';

const f = useContextCore();
const mock = useMockProvider();

/** No sink outside main's secret storage holds a canary; `wire` too unless the renderer was meant to see them. */
async function expectNowhere(core: AiCore, canaries = [CANARY], wire = true): Promise<void> {
  const ledger = await core.app.egress.ledger();
  const { text: diagnostics } = await core.app.app.diagnostics();
  const history = await core.app.history.search({ limit: 500 });
  const debug = runtimeInternals(core.core.services).debugState();
  const bytes = core.storeBytes();
  for (const canary of canaries) {
    expect(core.logger.lines.join('\n')).not.toContain(canary);
    if (wire) expect(core.wire.join('\n')).not.toContain(canary);
    expect(JSON.stringify(debug)).not.toContain(canary);
    expect(JSON.stringify(ledger)).not.toContain(canary);
    expect(JSON.stringify(history)).not.toContain(canary);
    expect(diagnostics).not.toContain(canary);
    expect(bytes).not.toContain(canary);
  }
}

describe('the key in every sink', () => {
  it('a provider that echoes the key everywhere it can still leaves it only in the secret store', async () => {
    await f.app.ai.setEnabled({ enabled: true });
    const { id } = await f.app.ai.providers.save({
      provider: { kind: 'anthropic', name: 'Anthropic', baseUrl: mock.origin, model: '' },
    });
    await f.app.ai.providers.setKey({ id, key: CANARY });
    const echo = { type: 'error', error: { type: 'authentication_error', message: `bad key ${CANARY}` } };
    const answers: Script[] = [
      {
        status: 401,
        headers: { 'content-type': 'application/json', 'x-echo': CANARY },
        chunks: [JSON.stringify(echo)],
      },
      {
        status: 429,
        headers: { 'retry-after': '1' },
        chunks: [JSON.stringify({ error: { message: CANARY } })],
      },
      { status: 400, chunks: [JSON.stringify({ error: CANARY })] },
      { status: 500, chunks: [`<html>${CANARY}</html>`] },
      {
        headers: { 'content-type': 'application/json' },
        chunks: [
          JSON.stringify({ data: [{ id: `model-${CANARY}` }, { id: 'claude-sonnet-x' }], has_more: false }),
        ],
      },
      { status: 200, chunks: [anthropicEvent('error', { error: { type: 'api_error', message: CANARY } })] },
    ];
    mock.respond = () => answers.shift() ?? { status: 503, chunks: [CANARY] };
    const results: unknown[] = [];
    for (let i = 0; i < 4; i++) results.push(await f.app.ai.providers.test({ id }));
    results.push(await f.app.ai.providers.models({ id }));
    results.push(await f.app.ai.providers.models({ id }).catch((error: unknown) => error));
    expect(results.slice(0, 4)).toMatchObject([
      { ok: false, error: { code: 'AUTH_FAILED' } },
      { ok: false, error: { code: 'RATE_LIMITED' } },
      { ok: false, error: { code: 'INVALID_INPUT' } },
      { ok: false, error: { code: 'IO_ERROR' } },
    ]);
    expect(results[4]).toEqual({ models: ['claude-sonnet-x'] });
    expect(JSON.stringify(results)).not.toContain(CANARY);
    // Every request carried it, to the provider only.
    expect(mock.requests.every((request) => request.headers['x-api-key'] === CANARY)).toBe(true);
    await f.app.ai.providers.remove({ id });
    await expectNowhere(f);
  });

  // WP 5.16 PR 4: the same through completions: a success, a 401 and a 400 that echo it, a network error, a cancel.
  it('completions that echo the key, fail or are cancelled leave it only in the secret store', async () => {
    const { id } = await f.app.ai.providers.save({
      provider: { kind: 'anthropic', name: 'Echo', baseUrl: mock.origin, model: 'claude-sonnet-x' },
    });
    await f.app.ai.providers.setKey({ id, key: CANARY });
    const unreachable = await f.app.ai.providers.save({
      provider: { kind: 'anthropic', name: 'Gone', baseUrl: 'http://127.0.0.1:9', model: 'claude-sonnet-x' },
    });
    await f.app.ai.providers.setKey({ id: unreachable.id, key: CANARY });
    const finished: unknown[] = [];
    f.app.on('ai.finished', (done) => finished.push(done));
    const answers: Script[] = [
      {
        headers: { 'content-type': 'text/event-stream' },
        chunks: anthropicStream([`echo ${CANARY}`.slice(0, 4)]),
      },
      {
        status: 401,
        chunks: [JSON.stringify({ error: { type: 'authentication_error', message: `bad ${CANARY}` } })],
      },
      {
        status: 400,
        chunks: [JSON.stringify({ error: { type: 'invalid_request_error', message: CANARY } })],
      },
    ];
    mock.respond = () =>
      answers.shift() ?? { headers: { 'content-type': 'text/event-stream' }, chunks: [], hang: true };
    const send = async (providerId: string) => {
      const { hash } = await f.app.ai.context({ request: request({ connectionId: null, providerId }) });
      return (await f.app.ai.complete({ contextHash: hash })).runId;
    };
    for (let at = 0; at < 3; at++) {
      await send(id);
      await eventually(() => finished.length === at + 1);
    }
    await send(unreachable.id);
    await eventually(() => finished.length === 4);
    const runId = await send(id);
    await eventually(() => mock.requests.length === 4);
    await f.app.ai.cancel({ runId });
    await eventually(() => finished.length === 5);
    expect(finished).toMatchObject([
      { status: 'ok' },
      { status: 'error', error: { code: 'AUTH_FAILED' } },
      { status: 'error', error: { code: 'INVALID_INPUT' } },
      { status: 'error' },
      { status: 'cancelled' },
    ]);
    expect(mock.requests.every((r) => r.headers['x-api-key'] === CANARY)).toBe(true);
    await expectNowhere(f);
  });

  it('a key removed, replaced or cleared by a move leaves nothing behind in the store', async () => {
    const { id } = await f.app.ai.providers.save({
      provider: { kind: 'anthropic', name: 'Anthropic', baseUrl: mock.origin, model: '' },
    });
    await f.app.ai.providers.setKey({ id, key: CANARY });
    await f.app.ai.providers.setKey({ id, key: 'sk-other-key-00000000' });
    await f.app.ai.providers.setKey({ id, key: CANARY });
    await f.app.ai.providers.save({
      provider: { id, kind: 'anthropic', name: 'Anthropic', baseUrl: 'https://api.anthropic.com', model: '' },
    });
    await expectNowhere(f);
  });
});

describe('a row value and a column comment in every sink', () => {
  it('go into the context the user is shown, and nowhere else', async () => {
    f.tables = [table('orders', [column('note', { comment: COMMENT_CANARY })])];
    const id = await f.connection();
    f.result('r1', id, ['note'], [[ROW_CANARY]]);
    const preview = await f.app.ai.context({
      request: request({
        connectionId: id,
        sql: 'SELECT note FROM orders',
        rows: { resultId: 'r1', count: 1 },
      }),
    });
    expect(preview.user).toContain(ROW_CANARY);
    expect(preview.user).toContain(COMMENT_CANARY);
    // Accepted as complete will accept it, and refused once used.
    const origin = { id: 'sinks', windowId: null };
    const kept = await aiOf(f.core.services).context(
      request({ connectionId: id, rows: { resultId: 'r1', count: 1 } }),
      origin,
      new AbortController().signal,
    );
    aiOf(f.core.services).takeContext(kept.hash, origin);
    expect(() => aiOf(f.core.services).takeContext(kept.hash, origin)).toThrow();
    for (const canary of [ROW_CANARY, COMMENT_CANARY]) expect(f.wire.join('\n')).toContain(canary);
    await expectNowhere(f, [ROW_CANARY, COMMENT_CANARY], false);
  });
});

describe('a row value and a column comment through a send', () => {
  it('reach the provider, and no other sink', async () => {
    const local = await f.app.ai.providers.save({
      provider: { kind: 'openaiCompatible', name: 'Local', baseUrl: `${mock.origin}/v1`, model: 'm1' },
    });
    mock.respond = () => ({ headers: { 'content-type': 'text/event-stream' }, chunks: openaiStream(['ok']) });
    f.tables = [table('orders', [column('note', { comment: COMMENT_CANARY })])];
    const id = await f.connection();
    f.result('r1', id, ['note'], [[ROW_CANARY]]);
    const finished = new Promise((resolve) => f.app.on('ai.finished', resolve));
    const { hash } = await f.app.ai.context({
      request: request({ connectionId: id, providerId: local.id, rows: { resultId: 'r1', count: 1 } }),
    });
    await f.app.ai.complete({ contextHash: hash });
    await expect(finished).resolves.toMatchObject({ status: 'ok' });
    expect(mock.requests[0]!.body).toContain(ROW_CANARY);
    expect(mock.requests[0]!.body).toContain(COMMENT_CANARY);
    await expectNowhere(f, [ROW_CANARY, COMMENT_CANARY], false);
  });
});
