import type { AiRequest } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import { expect } from 'vitest';

import { contract, nextEvent } from './_harness';
import { openFixture, openSqlite } from './_harness/live';

// ai.* (WPs 5.16 and 5.17, 2.42.0, 02 §5.as): the AI switch, providers and keys, each connection's opt-in, the context
// and completions. Owner: WP 5.16. Mock only until its PR 4, when the core calls a local mock provider.

const MOCK = { mockOnly: '5.16' } as const;

const ollama = {
  kind: 'openaiCompatible',
  name: 'Ollama',
  baseUrl: 'http://localhost:11434/v1',
  model: 'llama3.1',
} as const;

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

/** AI on, with a local provider that needs no key, as the default. */
async function aiOn(core: CoreClient): Promise<string> {
  await core.ai.setEnabled({ enabled: true });
  return (await core.ai.providers.save({ provider: ollama })).id;
}

/** Runs `sql` on the tab and resolves with the result it opened. */
async function resultOf(core: CoreClient, connectionId: string, sql: string): Promise<string> {
  const opened = nextEvent(core, 'query.resultOpened');
  const started = await core.query.run({ connectionId, sessionKey: 'tab:contract', sql, sqlOffset: 0 });
  if (started.status !== 'started') throw new Error('expected the read to run');
  return (await opened).result.resultId;
}

contract('ai', ({ test }) => {
  test(
    'status never carries a key',
    async ({ core }) => {
      const id = await aiOn(core);
      await core.ai.providers.setKey({ id, key: 'sk-contract-canary-5d1e' });
      const status = await core.ai.status();
      expect(status.providers).toEqual([expect.objectContaining({ id, hasKey: true, local: true })]);
      expect(JSON.stringify(status)).not.toContain('sk-contract-canary-5d1e');
      expect(JSON.stringify(await core.ai.providers.setKey({ id, key: null }))).not.toContain('sk-');
    },
    MOCK,
  );

  test(
    'saving a new base URL clears the key',
    async ({ core }) => {
      const id = await aiOn(core);
      await core.ai.providers.setKey({ id, key: 'sk-local' });
      await expect(
        core.ai.providers.save({ provider: { ...ollama, id, name: 'Renamed' } }),
      ).resolves.toMatchObject({
        hasKey: true,
      });
      await expect(
        core.ai.providers.save({ provider: { ...ollama, id, baseUrl: 'http://127.0.0.1:1234/v1' } }),
      ).resolves.toMatchObject({ hasKey: false, local: true });
    },
    MOCK,
  );

  test(
    'save refuses http to a host that is not loopback',
    async ({ core }) => {
      for (const baseUrl of [
        'http://192.168.1.20:11434/v1',
        'http://ollama.lan/v1',
        'ftp://api.example.com',
        'https://user:pw@api.example.com',
        'https://api.example.com/v1?key=x',
      ])
        await expect(
          core.ai.providers.save({ provider: { ...ollama, baseUrl } }),
          baseUrl,
        ).rejects.toMatchObject({
          code: 'INVALID_INPUT',
          data: { reason: 'insecureUrl' },
        });
      await expect(
        core.ai.providers.save({
          provider: { ...ollama, kind: 'anthropic', baseUrl: 'https://api.anthropic.com/' },
        }),
      ).resolves.toMatchObject({ baseUrl: 'https://api.anthropic.com', local: false, hasKey: false });
    },
    MOCK,
  );

  test(
    'setKey refuses a key with a space or a control character',
    async ({ core }) => {
      const id = await aiOn(core);
      for (const key of ['sk ant', 'sk\nX-Evil: 1', 'sk\u0000'])
        await expect(core.ai.providers.setKey({ id, key }), JSON.stringify(key)).rejects.toMatchObject({
          code: 'INVALID_INPUT',
        });
    },
    MOCK,
  );

  test(
    'context is blocked while AI is off',
    async ({ core }) => {
      await aiOn(core);
      await core.ai.setEnabled({ enabled: false });
      await expect(core.ai.context({ request: ask() })).resolves.toMatchObject({ blocked: 'aiDisabled' });
    },
    MOCK,
  );

  test(
    'complete refuses while AI is off',
    async ({ core }) => {
      await aiOn(core);
      const { hash } = await core.ai.context({ request: ask() });
      await core.ai.setEnabled({ enabled: false });
      await expect(core.ai.complete({ contextHash: hash })).rejects.toMatchObject({
        code: 'UNSUPPORTED',
        data: { blocked: 'aiDisabled' },
      });
      await core.ai.setEnabled({ enabled: true });
      // Turning AI off forgot the stored context.
      await expect(core.ai.complete({ contextHash: hash })).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        data: { reason: 'staleContext' },
      });
    },
    MOCK,
  );

  test(
    'context is blocked without access',
    async ({ core, target }) => {
      await aiOn(core);
      const connectionId = await openSqlite(core, target);
      const request = ask({ connectionId });
      await expect(core.ai.context({ request })).resolves.toMatchObject({ blocked: 'noAccess' });
      await core.ai.access.set({ connectionId, enabled: true });
      await expect(core.ai.context({ request })).resolves.toMatchObject({ blocked: null });
      await expect(core.ai.access.set({ connectionId, enabled: false })).resolves.toBeNull();
      await expect(core.ai.access.list()).resolves.toEqual([]);
      await expect(core.ai.context({ request })).resolves.toMatchObject({ blocked: 'noAccess' });
    },
    MOCK,
  );

  test(
    'access.set needs the name for a protected connection',
    async ({ core }) => {
      const prod = await openFixture(core, 'prod-eu');
      await expect(core.ai.access.set({ connectionId: prod, enabled: true })).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        data: { reason: 'nameMismatch' },
      });
      await expect(
        core.ai.access.set({ connectionId: prod, enabled: true, confirmName: 'prod-eu' }),
      ).resolves.toMatchObject({ connectionId: prod, needsConfirm: false });
    },
    MOCK,
  );

  test(
    'access shows needsConfirm after a connection becomes protected',
    async ({ core, target }) => {
      await aiOn(core);
      const connectionId = await openSqlite(core, target);
      await core.ai.access.set({ connectionId, enabled: true });
      const config = await core.connections.get({ id: connectionId });
      const { order: _o, storedSecrets: _s, createdAt: _c, updatedAt: _u, lastUsedAt: _l, ...draft } = config;
      void [_o, _s, _c, _u, _l];
      await core.connections.save({ draft: { ...draft, environment: 'production' } });
      await expect(core.ai.access.list()).resolves.toEqual([
        expect.objectContaining({ connectionId, needsConfirm: true }),
      ]);
      await expect(core.ai.context({ request: ask({ connectionId }) })).resolves.toMatchObject({
        blocked: 'needsConfirm',
      });
    },
    MOCK,
  );

  test(
    'rows from a protected connection are blocked',
    async ({ core }) => {
      await aiOn(core);
      const prod = await openFixture(core, 'prod-eu');
      await core.ai.access.set({ connectionId: prod, enabled: true, confirmName: 'prod-eu' });
      const resultId = await resultOf(core, prod, 'SELECT * FROM customers LIMIT 3');
      await expect(
        core.ai.context({ request: ask({ connectionId: prod, rows: { resultId, count: 3 } }) }),
      ).resolves.toMatchObject({ blocked: 'protectedRows' });
    },
    MOCK,
  );

  test(
    'rows always need review',
    async ({ core, target }) => {
      await aiOn(core);
      const connectionId = await openSqlite(core, target);
      await core.ai.access.set({ connectionId, enabled: true });
      const first = await core.ai.context({ request: ask({ connectionId }) });
      expect(first).toMatchObject({ needsReview: true, blocked: null });
      const finished = nextEvent(core, 'ai.finished');
      await core.ai.complete({ contextHash: first.hash });
      await finished;
      await expect(core.ai.context({ request: ask({ connectionId }) })).resolves.toMatchObject({
        needsReview: false,
      });
      const resultId = await resultOf(core, connectionId, 'SELECT 1 AS a');
      const withRows = await core.ai.context({
        request: ask({ connectionId, rows: { resultId, count: 1 } }),
      });
      expect(withRows).toMatchObject({ needsReview: true, blocked: null });
      expect(withRows.parts).toContainEqual(expect.objectContaining({ kind: 'rows', count: 1 }));
    },
    MOCK,
  );

  test(
    'complete refuses an unknown or used hash',
    async ({ core }) => {
      await aiOn(core);
      await expect(core.ai.complete({ contextHash: 'f'.repeat(64) })).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        data: { reason: 'staleContext' },
      });
      const { hash } = await core.ai.context({ request: ask() });
      const finished = nextEvent(core, 'ai.finished');
      await expect(core.ai.complete({ contextHash: hash })).resolves.toMatchObject({
        runId: expect.any(String) as string,
      });
      await expect(core.ai.complete({ contextHash: hash })).rejects.toMatchObject({
        data: { reason: 'staleContext' },
      });
      await finished;
    },
    MOCK,
  );

  test(
    'deltas and finished reach only the calling window',
    async ({ core, openWindow }) => {
      await aiOn(core);
      const other = openWindow('w2');
      const elsewhere: string[] = [];
      other.on('ai.delta', () => elsewhere.push('delta'));
      other.on('ai.finished', () => elsewhere.push('finished'));
      const text: string[] = [];
      core.on('ai.delta', ({ text: delta }) => text.push(delta));
      const { hash } = await core.ai.context({ request: ask() });
      // Another window can't send this window's context.
      await expect(other.ai.complete({ contextHash: hash })).rejects.toMatchObject({
        data: { reason: 'staleContext' },
      });
      const finished = nextEvent(core, 'ai.finished');
      const { runId } = await core.ai.complete({ contextHash: hash });
      await expect(finished).resolves.toMatchObject({ runId, status: 'ok', error: null, truncated: false });
      expect(text.join('')).not.toBe('');
      expect(elsewhere).toEqual([]);
    },
    MOCK,
  );

  test(
    'cancel ends with status cancelled',
    async ({ core, openWindow }) => {
      await aiOn(core);
      const { hash } = await core.ai.context({ request: ask() });
      const finished = nextEvent(core, 'ai.finished');
      const { runId } = await core.ai.complete({ contextHash: hash });
      await expect(openWindow('w2').ai.cancel({ runId })).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await core.ai.cancel({ runId });
      await expect(finished).resolves.toMatchObject({ runId, status: 'cancelled' });
    },
    MOCK,
  );
});
