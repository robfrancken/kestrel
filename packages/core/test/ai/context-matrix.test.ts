import { AI_TASKS, type AiRequest, type AiTask } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { node, plan, request, useContextCore } from './context-fixtures';

// AI-4, review focus 2 (WP 5.16 PR 3, plan §3.3.2): every task, on a connection opted in or not, protected (confirmed,
// unconfirmed, became protected after its opt-in) or not, with rows or without, and with AI on or off, sends the parts
// of the plan's table, or nothing with the right `blocked`. A tab without a connection asks with no schema and no rows.

const f = useContextCore();

type Access = 'none' | 'optedIn' | 'protectedConfirmed' | 'becameProtected';

const ACCESS: Access[] = ['none', 'optedIn', 'protectedConfirmed', 'becameProtected'];

/** The request for `task`, with the fields it needs. */
function requestFor(task: AiTask, connectionId: string | null, rows: boolean): AiRequest {
  const base = {
    connectionId,
    task,
    prompt: task === 'generate' ? 'Count the orders' : '',
    sql: 'SELECT * FROM orders',
  };
  switch (task) {
    case 'generate':
      return request({ ...base, rows: rows ? { resultId: 'r1', count: 1 } : null });
    case 'explainQuery':
      return request(base);
    case 'fixError':
      return request({
        ...base,
        error: { message: 'no such column: x', hint: null, engineCode: null, position: 8 },
      });
    case 'explainPlan':
      return request({ ...base, plan: plan(node('1', [], 'orders')) });
  }
}

/** The parts each task sends on an opted-in connection (plan §3.3.2). */
const PARTS: Record<AiTask, string[]> = {
  generate: ['instructions', 'prompt', 'sql', 'schema'],
  explainQuery: ['instructions', 'sql', 'schema'],
  fixError: ['instructions', 'sql', 'error', 'schema'],
  explainPlan: ['instructions', 'sql', 'plan', 'schema'],
};

async function connectionWith(access: Access): Promise<string | null> {
  const store = f.core.services.store;
  switch (access) {
    case 'none':
      return f.connection({}, false);
    case 'optedIn':
      return f.connection();
    case 'protectedConfirmed':
      return f.connection({ environment: 'production' });
    case 'becameProtected': {
      const id = await f.connection();
      store.connections.save({ ...store.connections.get(id)!, environment: 'staging' });
      return id;
    }
  }
}

const cases = AI_TASKS.flatMap((task) =>
  ACCESS.flatMap((access) =>
    (task === 'generate' ? [false, true] : [false]).flatMap((rows) =>
      [true, false].map((enabled) => ({ task, access, rows, enabled })),
    ),
  ),
);

describe('the context matrix', () => {
  it.each(cases)('$task, $access, rows: $rows, AI on: $enabled', async ({ task, access, rows, enabled }) => {
    const id = await connectionWith(access);
    f.result('r1', id!, ['n'], [[1]]);
    if (!enabled) await f.app.ai.setEnabled({ enabled: false });
    const preview = await f.app.ai.context({ request: requestFor(task, id, rows) });
    const expected = !enabled
      ? 'aiDisabled'
      : access === 'none'
        ? 'noAccess'
        : access === 'becameProtected'
          ? 'needsConfirm'
          : rows && access === 'protectedConfirmed'
            ? 'protectedRows'
            : null;
    expect(preview.blocked).toBe(expected);
    if (expected !== null) {
      expect(preview).toMatchObject({ system: '', user: '', parts: [], estimatedTokens: 0 });
      return;
    }
    expect(preview.parts.map((p) => p.kind)).toEqual([...PARTS[task], ...(rows ? ['rows'] : [])]);
    expect(preview.needsReview).toBe(true);
    expect(preview.provider).toEqual({
      id: f.providerId,
      name: 'Anthropic',
      host: 'api.anthropic.com',
      local: false,
    });
  });

  it.each(AI_TASKS)('%s on a tab without a connection sends no schema', async (task) => {
    const preview = await f.app.ai.context({ request: requestFor(task, null, false) });
    expect(preview.blocked).toBeNull();
    expect(preview.parts.map((p) => p.kind)).toEqual(PARTS[task].filter((kind) => kind !== 'schema'));
  });

  it('no provider, no key or no model is blocked before anything is read', async () => {
    const id = await f.connection();
    const ask = () => f.app.ai.context({ request: request({ connectionId: id }) });
    await f.app.ai.providers.save({
      provider: {
        id: f.providerId,
        kind: 'anthropic',
        name: 'Anthropic',
        baseUrl: 'https://api.anthropic.com',
        model: '',
      },
    });
    await expect(ask()).resolves.toMatchObject({ blocked: 'noModel', parts: [] });
    await f.app.ai.providers.setKey({ id: f.providerId, key: null });
    await expect(ask()).resolves.toMatchObject({ blocked: 'noKey', parts: [] });
    await f.app.ai.providers.remove({ id: f.providerId });
    await expect(ask()).resolves.toMatchObject({ blocked: 'noProvider', provider: null, parts: [] });
    // An OpenAI-compatible provider may need no key.
    const local = await f.app.ai.providers.save({
      provider: {
        kind: 'openaiCompatible',
        name: 'Ollama',
        baseUrl: 'http://localhost:11434/v1',
        model: 'llama',
      },
    });
    await expect(
      f.app.ai.context({ request: request({ connectionId: id, providerId: local.id }) }),
    ).resolves.toMatchObject({ blocked: null, provider: { host: 'localhost:11434', local: true } });
  });
});
