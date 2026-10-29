import { describe, expect, it } from 'vitest';

import { runtimeInternals } from '#core/runtime/internals';
import { useAiCore, type AiCore } from './harness';
import { anthropicEvent, useMockProvider, type Script } from './mock-provider';

// AI-3, review focus 1 (WP 5.16 PR 2): a canary key goes into main's secret storage and to the provider, and nowhere
// else, even when the provider echoes it back in an error body, a rate-limit answer or a model's name. No log line, no
// message to the renderer (answers, errors and events), no runtime debug state, no ledger row, no diagnostics export
// and no byte of the app store holds it. PRs 3 and 4 add a canary row value and column comment to the same sinks once
// the context builder sends them.

const CANARY = 'sk-ant-api03-canary-5b9e0f21d7';

const f = useAiCore();
const mock = useMockProvider();

/** No sink outside main's secret storage holds the canary. */
async function expectNowhere(core: AiCore): Promise<void> {
  const ledger = await core.app.egress.ledger();
  const { text: diagnostics } = await core.app.app.diagnostics();
  const debug = runtimeInternals(core.core.services).debugState();
  expect(core.logger.lines.join('\n')).not.toContain(CANARY);
  expect(core.wire.join('\n')).not.toContain(CANARY);
  expect(JSON.stringify(debug)).not.toContain(CANARY);
  expect(JSON.stringify(ledger)).not.toContain(CANARY);
  expect(diagnostics).not.toContain(CANARY);
  expect(core.storeBytes()).not.toContain(CANARY);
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
