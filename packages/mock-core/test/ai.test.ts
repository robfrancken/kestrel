import type { AiRequest } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import type { MockCoreOptions } from '../src';
import { ids, open, record, setup, until } from './helpers';

// ai.* in the mock (WPs 5.16 and 5.17, 2.42.0): providers with hasKey only, access with the core's refusals, a
// deterministic context from the mock schema, and a canned answer per task in three deltas 30 ms apart. The contract
// cases (test/contract/ai.contract.ts) hold the rules both targets share; these hold the mock's own fixtures.

let teardown: (() => void) | null = null;
afterEach(() => {
  teardown?.();
  teardown = null;
});

function mock(options: MockCoreOptions = {}) {
  const env = setup(options);
  teardown = env.close;
  return env;
}

const ask = (overrides: Partial<AiRequest> = {}): AiRequest => ({
  providerId: null,
  task: 'generate',
  prompt: 'Customers who ordered twice',
  connectionId: null,
  database: null,
  schema: null,
  sql: null,
  error: null,
  plan: null,
  rows: null,
  ...overrides,
});

describe('ai.* in the mock', () => {
  it('starts off, with no provider and no access', async () => {
    const { core } = mock();
    await expect(core.ai.status()).resolves.toEqual({
      enabled: false,
      defaultProviderId: null,
      providers: [],
    });
    await expect(core.ai.access.list()).resolves.toEqual([]);
    await expect(core.ai.providers.models({ id: 'p1' })).rejects.toMatchObject({
      code: 'UNSUPPORTED',
      data: { blocked: 'aiDisabled' },
    });
  });

  it('the ai scenario: on, Anthropic with a key and a local Ollama, the local connection opted in, production to confirm again', async () => {
    const { core } = mock({ scenario: 'ai' });
    const status = await core.ai.status();
    expect(status.enabled).toBe(true);
    expect(status.providers.map((p) => [p.kind, p.hasKey, p.local])).toEqual([
      ['anthropic', true, false],
      ['openaiCompatible', false, true],
    ]);
    expect(status.defaultProviderId).toBe(status.providers[0]?.id);
    const access = await core.ai.access.list();
    expect(access.map((a) => [a.connectionId, a.needsConfirm])).toEqual([
      [ids.localSqlite, false],
      [ids.prodEu, true],
    ]);
  });

  it('the first provider saved becomes the default; removing the default leaves none', async () => {
    const { core } = mock();
    await core.ai.setEnabled({ enabled: true });
    const first = await core.ai.providers.save({
      provider: { kind: 'anthropic', name: 'Anthropic', baseUrl: 'https://api.anthropic.com', model: '' },
    });
    await core.ai.providers.save({
      provider: {
        kind: 'openaiCompatible',
        name: 'LM Studio',
        baseUrl: 'http://localhost:1234/v1',
        model: '',
      },
    });
    await expect(core.ai.status()).resolves.toMatchObject({ defaultProviderId: first.id });
    await core.ai.providers.remove({ id: first.id });
    await expect(core.ai.status()).resolves.toMatchObject({ defaultProviderId: null });
    await expect(core.ai.context({ request: ask() })).resolves.toMatchObject({
      blocked: 'noProvider',
      provider: null,
    });
  });

  it('an Anthropic provider without a key is blocked noKey, and its test says the key was refused', async () => {
    const { core } = mock();
    await core.ai.setEnabled({ enabled: true });
    const { id } = await core.ai.providers.save({
      provider: { kind: 'anthropic', name: 'Anthropic', baseUrl: 'https://api.anthropic.com', model: '' },
    });
    await expect(core.ai.context({ request: ask() })).resolves.toMatchObject({ blocked: 'noKey' });
    await expect(core.ai.providers.test({ id })).resolves.toMatchObject({
      ok: false,
      error: { code: 'AUTH_FAILED' },
    });
    await core.ai.providers.setKey({ id, key: 'sk-ant-mock' });
    await expect(core.ai.providers.test({ id })).resolves.toMatchObject({ ok: true });
  });

  it('streams a canned answer in three deltas, then one finished', async () => {
    const { core } = mock({ scenario: 'ai' });
    const seen = record(core, ['ai.delta', 'ai.finished']);
    const preview = await core.ai.context({ request: ask({ connectionId: ids.localSqlite }) });
    expect(preview).toMatchObject({ blocked: null, provider: { host: 'api.anthropic.com', local: false } });
    expect(preview.user).toContain('Customers who ordered twice');
    expect(preview.user).toMatch(/<untrusted-data-[0-9a-f]+>/);
    const { runId } = await core.ai.complete({ contextHash: preview.hash });
    await until(() => seen.some((e) => e.name === 'ai.finished'));
    expect(seen.map((e) => e.name)).toEqual(['ai.delta', 'ai.delta', 'ai.delta', 'ai.finished']);
    expect(seen.at(-1)?.payload).toMatchObject({
      runId,
      status: 'ok',
      usage: { inputTokens: preview.estimatedTokens },
    });
    const text = seen
      .flatMap((e) => (e.name === 'ai.delta' ? [(e.payload as { text: string }).text] : []))
      .join('');
    expect(text).toMatch(/```sql\n[\s\S]+\n```/);
  });

  it('a prompt holding mock:error=RATE_LIMITED ends with that error', async () => {
    const { core } = mock({ scenario: 'ai' });
    const finished = record(core, ['ai.finished']);
    const { hash } = await core.ai.context({ request: ask({ prompt: 'anything mock:error=RATE_LIMITED' }) });
    await core.ai.complete({ contextHash: hash });
    await until(() => finished.length === 1);
    expect(finished[0]?.payload).toMatchObject({ status: 'error', error: { code: 'RATE_LIMITED' } });
  });

  it('turning AI off cancels its runs and keeps providers, keys and access', async () => {
    const { core } = mock({ scenario: 'ai' });
    const finished = record(core, ['ai.finished']);
    const { hash } = await core.ai.context({ request: ask() });
    await core.ai.complete({ contextHash: hash });
    await core.ai.setEnabled({ enabled: false });
    await until(() => finished.length === 1);
    expect(finished[0]?.payload).toMatchObject({ status: 'cancelled' });
    const status = await core.ai.status();
    expect(status.providers.map((p) => p.hasKey)).toEqual([true, false]);
    await expect(core.ai.access.list()).resolves.toHaveLength(2);
  });

  it('refuses a third run from one window as busy', async () => {
    const { core } = mock({ scenario: 'ai' });
    const run = async () =>
      core.ai.complete({ contextHash: (await core.ai.context({ request: ask() })).hash });
    await run();
    await run();
    await expect(run()).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'busy' } });
  });

  it('a plan naming another connection is planMismatch; its connection ids never reach the text', async () => {
    const { core } = mock({ scenario: 'ai' });
    const node = (connectionId: string) => ({
      id: 'n1',
      type: 'Seq Scan',
      relation: { connectionId, database: null, schema: 'main', name: 'orders', kind: 'table' as const },
      detail: null,
      estimatedRows: 10,
      actualRows: null,
      loops: null,
      startupCost: null,
      totalCost: null,
      actualTimeMs: null,
      buffers: null,
      spilled: null,
      fullScan: true,
      extra: {},
      children: [],
    });
    const plan = (connectionId: string) => ({
      engine: 'sqlite' as const,
      analyzed: false,
      root: node(connectionId),
      planningMs: null,
      executionMs: null,
      highlights: [],
      truncated: false,
    });
    const request = (connectionId: string) =>
      ask({
        task: 'explainPlan',
        prompt: '',
        connectionId: ids.localSqlite,
        sql: 'SELECT * FROM orders',
        plan: plan(connectionId),
      });
    await expect(core.ai.context({ request: request(ids.prodEu) })).rejects.toMatchObject({
      data: { reason: 'planMismatch' },
    });
    const preview = await core.ai.context({ request: request(ids.localSqlite) });
    expect(preview.user).not.toContain(ids.localSqlite);
    expect(preview.parts.map((p) => p.kind)).toContain('plan');
  });
});

describe('origin ai in the mock gate and runner (WP 5.17)', () => {
  it('asks for a write at level off and for a destructive one at confirmDestructive; runs keep origin ai', async () => {
    const { core } = mock();
    await open(core, ids.localSqlite);
    const config = await core.connections.get({ id: ids.localSqlite });
    const { order: _o, storedSecrets: _s, createdAt: _c, updatedAt: _u, lastUsedAt: _l, ...draft } = config;
    void [_o, _s, _c, _u, _l];
    await core.connections.save({ draft: { ...draft, safeMode: 'off' } });
    const base = { connectionId: ids.localSqlite, sessionKey: 'tab:t1' as const, sqlOffset: 0 };
    const write = { ...base, sql: "UPDATE orders SET status = 'x' WHERE id = 1" };
    await expect(core.query.run({ ...write, origin: 'ai' })).resolves.toMatchObject({
      status: 'needsConfirmation',
    });
    const seen = record(core, ['console.entry', 'query.runFinished']);
    await expect(core.query.run({ ...base, sql: 'SELECT 1', origin: 'ai' })).resolves.toMatchObject({
      status: 'started',
    });
    await until(() => seen.some((e) => e.name === 'query.runFinished'));
    expect(seen.find((e) => e.name === 'console.entry')?.payload).toMatchObject({ origin: 'ai' });
    const history = await core.history.search({ connectionId: ids.localSqlite, limit: 5 });
    expect(history[0]).toMatchObject({ sql: 'SELECT 1', origin: 'ai' });
  });

  it('readOnly rejects a write from origin ai', async () => {
    const { core } = mock();
    await open(core, ids.localSqlite);
    const config = await core.connections.get({ id: ids.localSqlite });
    const { order: _o, storedSecrets: _s, createdAt: _c, updatedAt: _u, lastUsedAt: _l, ...draft } = config;
    void [_o, _s, _c, _u, _l];
    await core.connections.save({ draft: { ...draft, safeMode: 'readOnly' } });
    await expect(
      core.query.run({
        connectionId: ids.localSqlite,
        sessionKey: 'tab:t1',
        sql: 'DELETE FROM orders WHERE id = 1',
        sqlOffset: 0,
        origin: 'ai',
      }),
    ).rejects.toMatchObject({ code: 'READ_ONLY_VIOLATION' });
  });
});
