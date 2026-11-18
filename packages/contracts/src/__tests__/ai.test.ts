import { describe, expect, it } from 'vitest';

import {
  AI_BLOCKED,
  AI_CONTEXT_MAX_BYTES,
  AI_DELTA_MAX_BYTES,
  AI_KEY_MAX,
  AI_PLAN_MAX_BYTES,
  AI_PROMPT_MAX_BYTES,
  AI_REASONS,
  AI_ROWS_MAX,
  AI_SQL_MAX_BYTES,
  AiContextPreviewSchema,
  AiProviderSchema,
  AiRequestSchema,
  AiStatusSchema,
  CORE_EVENTS,
  CORE_METHODS,
  NAMESPACE_OWNERS,
  SafetyOriginSchema,
  SafetyReasonSchema,
  type ExplainNode,
} from '../index';

// WPs 5.16 and 5.17 (2.42.0, 02 §5.as; plan `.superpowers/plans/2026-10-29-wp-5.16-5.17-ai.md` §5): AI providers,
// each connection's opt-in, the context the user sees and completions, and the origin `ai`.

const node = (id: string, children: ExplainNode[] = []): ExplainNode => ({
  id,
  type: 'Seq Scan',
  relation: { connectionId: 'c1', database: null, schema: 'public', name: 'orders', kind: 'table' },
  detail: "Filter: (status = 'open')",
  estimatedRows: 100,
  actualRows: null,
  loops: null,
  startupCost: 0,
  totalCost: 10,
  actualTimeMs: null,
  buffers: null,
  spilled: null,
  fullScan: true,
  extra: {},
  children,
});

/** A plan as an AI request carries it: the normalised tree, never `raw`. */
const plan = (root: ExplainNode = node('n1')) => ({
  engine: 'postgres' as const,
  analyzed: false,
  root,
  planningMs: null,
  executionMs: null,
  highlights: [],
  truncated: false,
});

const request = {
  providerId: null,
  task: 'generate' as const,
  prompt: 'Orders placed this week',
  connectionId: 'c1',
  database: null,
  schema: null,
  sql: null,
  error: null,
  plan: null,
  rows: null,
};

const provider = {
  id: 'p1',
  kind: 'anthropic' as const,
  name: 'Anthropic',
  baseUrl: 'https://api.anthropic.com',
  model: 'claude-sonnet',
  hasKey: true,
  local: false,
};

const accepts = (call: string, params: unknown): boolean =>
  CORE_METHODS[call as keyof typeof CORE_METHODS].params.safeParse(params).success;

describe('the ai origin and reachesOutside', () => {
  it('ai is a safety origin, and reachesOutside a reason', () => {
    expect(SafetyOriginSchema.options).toContain('ai');
    expect(SafetyReasonSchema.options).toContain('reachesOutside');
  });

  it('query.run and explain.plan take origin editor or ai, and nothing else', () => {
    const run = { connectionId: 'c1', sessionKey: 'tab:t1', sql: 'SELECT 1', sqlOffset: 0 };
    const explain = { connectionId: 'c1', sessionKey: 'tab:t1', sql: 'SELECT 1' };
    for (const [call, params] of [
      ['query.run', run],
      ['explain.plan', explain],
    ] as const) {
      expect(accepts(call, params), call).toBe(true);
      expect(accepts(call, { ...params, origin: 'editor' }), call).toBe(true);
      expect(accepts(call, { ...params, origin: 'ai' }), call).toBe(true);
      for (const origin of ['mcp', 'app', 'grid'])
        expect(accepts(call, { ...params, origin }), origin).toBe(false);
    }
  });
});

describe('ai.* (WPs 5.16 and 5.17)', () => {
  it('is a shared namespace of 13 methods and 3 events', () => {
    expect(NAMESPACE_OWNERS['ai']).toBe('shared');
    expect(
      Object.keys(CORE_METHODS)
        .filter((name) => name.startsWith('ai.'))
        .sort(),
    ).toEqual([
      'ai.access.list',
      'ai.access.set',
      'ai.cancel',
      'ai.complete',
      'ai.context',
      'ai.providers.models',
      'ai.providers.remove',
      'ai.providers.save',
      'ai.providers.setDefault',
      'ai.providers.setKey',
      'ai.providers.test',
      'ai.setEnabled',
      'ai.status',
    ]);
    expect(CORE_EVENTS['ai.changed'].routing).toBe('broadcast');
    expect(CORE_EVENTS['ai.delta'].routing).toBe('origin');
    expect(CORE_EVENTS['ai.finished'].routing).toBe('origin');
  });

  it('names the reasons and the blocks the plan names', () => {
    expect([...AI_REASONS].sort()).toEqual(
      ['busy', 'insecureUrl', 'nameMismatch', 'planMismatch', 'resultMismatch', 'staleContext'].sort(),
    );
    expect([...AI_BLOCKED].sort()).toEqual(
      [
        'aiDisabled',
        'needsConfirm',
        'noAccess',
        'noKey',
        'noModel',
        'noProvider',
        'protectedRows',
        'tooLarge',
      ].sort(),
    );
  });

  it('a provider has hasKey, never a key: one that carries a key fails, alone or in the status', () => {
    expect(AiProviderSchema.safeParse(provider).success).toBe(true);
    expect(AiProviderSchema.safeParse({ ...provider, key: 'sk-secret' }).success).toBe(false);
    const status = { enabled: true, defaultProviderId: 'p1', providers: [provider] };
    expect(AiStatusSchema.safeParse(status).success).toBe(true);
    expect(
      AiStatusSchema.safeParse({ ...status, providers: [{ ...provider, apiKey: 'sk-secret' }] }).success,
    ).toBe(false);
    expect(AiStatusSchema.safeParse({ ...status, key: 'sk-secret' }).success).toBe(false);
    expect(AiProviderSchema.safeParse({ ...provider, name: 'x'.repeat(65) }).success).toBe(false);
    expect(AiProviderSchema.safeParse({ ...provider, model: 'x'.repeat(201) }).success).toBe(false);
    expect(AiProviderSchema.safeParse({ ...provider, kind: 'gemini' }).success).toBe(false);
  });

  it('save takes a kind, a name, a base URL of at most 2,048 bytes and a model, never a key', () => {
    const draft = {
      kind: 'openaiCompatible',
      name: 'Ollama',
      baseUrl: 'http://localhost:11434/v1',
      model: '',
    };
    expect(accepts('ai.providers.save', { provider: draft })).toBe(true);
    expect(accepts('ai.providers.save', { provider: { ...draft, id: 'p1' } })).toBe(true);
    expect(accepts('ai.providers.save', { provider: { ...draft, key: 'sk-x' } })).toBe(false);
    expect(
      accepts('ai.providers.save', { provider: { ...draft, baseUrl: `https://a.io/${'x'.repeat(2048)}` } }),
    ).toBe(false);
    expect(accepts('ai.providers.save', { provider: { ...draft, name: '' } })).toBe(false);
  });

  it('setKey takes printable ASCII without spaces, at most 4,096 bytes, or null', () => {
    expect(accepts('ai.providers.setKey', { id: 'p1', key: 'sk-ant-api03-abc_DEF' })).toBe(true);
    expect(accepts('ai.providers.setKey', { id: 'p1', key: null })).toBe(true);
    expect(accepts('ai.providers.setKey', { id: 'p1', key: 'k'.repeat(AI_KEY_MAX) })).toBe(true);
    for (const key of ['', 'sk ant', 'sk\r\nx-evil: 1', 'sk\tx', 'k'.repeat(AI_KEY_MAX + 1), 'clé'])
      expect(accepts('ai.providers.setKey', { id: 'p1', key }), JSON.stringify(key)).toBe(false);
  });

  it('access.set takes the confirmed name for a protected connection', () => {
    expect(accepts('ai.access.set', { connectionId: 'c1', enabled: true })).toBe(true);
    expect(accepts('ai.access.set', { connectionId: 'c1', enabled: true, confirmName: 'prod' })).toBe(true);
    expect(accepts('ai.access.set', { connectionId: '', enabled: true })).toBe(false);
    expect(
      accepts('ai.access.set', { connectionId: 'c1', enabled: true, confirmName: 'x'.repeat(257) }),
    ).toBe(false);
  });
});

describe('AiRequest', () => {
  it('bounds the prompt at 8 KiB and the SQL at 100 KiB', () => {
    expect(AiRequestSchema.safeParse(request).success).toBe(true);
    expect(
      AiRequestSchema.safeParse({ ...request, prompt: 'é'.repeat(AI_PROMPT_MAX_BYTES / 2 + 1) }).success,
    ).toBe(false);
    const sql = (bytes: number) => ({ ...request, task: 'explainQuery', prompt: '', sql: 'x'.repeat(bytes) });
    expect(AiRequestSchema.safeParse(sql(AI_SQL_MAX_BYTES)).success).toBe(true);
    expect(AiRequestSchema.safeParse(sql(AI_SQL_MAX_BYTES + 1)).success).toBe(false);
  });

  it('each task carries what it needs: a typed prompt, the statement, the error, the plan', () => {
    const ok = (overrides: object) => AiRequestSchema.safeParse({ ...request, ...overrides }).success;
    expect(ok({ prompt: '   ' })).toBe(false);
    expect(ok({ task: 'explainQuery', prompt: '' })).toBe(false);
    expect(ok({ task: 'explainQuery', prompt: '', sql: 'SELECT 1' })).toBe(true);
    const error = {
      message: 'relation "ordrs" does not exist',
      hint: null,
      engineCode: '42P01',
      position: 15,
    };
    expect(ok({ task: 'fixError', prompt: '', sql: 'SELECT * FROM ordrs' })).toBe(false);
    expect(ok({ task: 'fixError', prompt: '', sql: 'SELECT * FROM ordrs', error })).toBe(true);
    expect(ok({ task: 'explainPlan', prompt: '', sql: 'SELECT 1' })).toBe(false);
    expect(ok({ task: 'explainPlan', prompt: '', sql: 'SELECT 1', plan: plan() })).toBe(true);
  });

  it('attaches 1 to 20 rows of a result, and only to generate', () => {
    const rows = (count: number) => ({ ...request, rows: { resultId: 'r1', count } });
    expect(AiRequestSchema.safeParse(rows(1)).success).toBe(true);
    expect(AiRequestSchema.safeParse(rows(AI_ROWS_MAX)).success).toBe(true);
    expect(AiRequestSchema.safeParse(rows(0)).success).toBe(false);
    expect(AiRequestSchema.safeParse(rows(AI_ROWS_MAX + 1)).success).toBe(false);
    expect(
      AiRequestSchema.safeParse({ ...rows(1), task: 'explainQuery', prompt: '', sql: 'SELECT 1' }).success,
    ).toBe(false);
  });

  it('a plan carries no raw text, and at most 512 KiB of JSON', () => {
    const explainPlan = { ...request, task: 'explainPlan', prompt: '', sql: 'SELECT 1' };
    const raw = { format: 'text', text: 'Seq Scan on orders' };
    expect(AiRequestSchema.safeParse({ ...explainPlan, plan: { ...plan(), raw } }).success).toBe(false);
    const wide = node(
      'root',
      Array.from({ length: 400 }, (_, i) => ({
        ...node(`c${i}`),
        detail: 'x'.repeat(AI_PLAN_MAX_BYTES / 400),
      })),
    );
    expect(JSON.stringify(plan(wide)).length).toBeGreaterThan(AI_PLAN_MAX_BYTES);
    expect(AiRequestSchema.safeParse({ ...explainPlan, plan: plan(wide) }).success).toBe(false);
  });
});

describe('the preview and the stream', () => {
  const preview = {
    hash: 'a'.repeat(64),
    provider: { id: 'p1', name: 'Anthropic', host: 'api.anthropic.com', local: false },
    model: 'claude-sonnet',
    system: 'You help write SQL.',
    user: 'Orders placed this week',
    parts: [{ kind: 'prompt', bytes: 23, count: null, truncated: false }],
    estimatedTokens: 8,
    needsReview: true,
    blocked: null,
  };

  it('names the hash, the provider, the parts and why it is blocked', () => {
    expect(AiContextPreviewSchema.safeParse(preview).success).toBe(true);
    expect(
      AiContextPreviewSchema.safeParse({ ...preview, blocked: 'noAccess', provider: null }).success,
    ).toBe(true);
    expect(AiContextPreviewSchema.safeParse({ ...preview, hash: 'not-a-hash' }).success).toBe(false);
    expect(AiContextPreviewSchema.safeParse({ ...preview, blocked: 'offline' }).success).toBe(false);
    expect(AiContextPreviewSchema.safeParse({ ...preview, blocked: 'noModel', model: '' }).success).toBe(
      true,
    );
  });

  it('its provider carries no key, and system and user hold at most 1 MiB each', () => {
    expect(
      AiContextPreviewSchema.safeParse({ ...preview, provider: { ...preview.provider, key: 'sk-secret' } })
        .success,
    ).toBe(false);
    for (const field of ['system', 'user']) {
      const sized = (bytes: number) => ({ ...preview, [field]: 'x'.repeat(bytes) });
      expect(AiContextPreviewSchema.safeParse(sized(AI_CONTEXT_MAX_BYTES)).success, field).toBe(true);
      expect(AiContextPreviewSchema.safeParse(sized(AI_CONTEXT_MAX_BYTES + 1)).success, field).toBe(false);
    }
  });

  it('complete takes only the hash; a delta holds at most 64 KiB', () => {
    expect(accepts('ai.complete', { contextHash: 'a'.repeat(64) })).toBe(true);
    expect(accepts('ai.complete', { contextHash: 'a'.repeat(64), request })).toBe(false);
    const delta = CORE_EVENTS['ai.delta'].payload;
    expect(delta.safeParse({ runId: 'r1', text: 'x'.repeat(AI_DELTA_MAX_BYTES) }).success).toBe(true);
    expect(delta.safeParse({ runId: 'r1', text: 'x'.repeat(AI_DELTA_MAX_BYTES + 1) }).success).toBe(false);
  });

  it('a run id is 1 to 128 characters, in complete’s result, cancel and both events', () => {
    const complete = CORE_METHODS['ai.complete'].result;
    const delta = CORE_EVENTS['ai.delta'].payload;
    const finished = CORE_EVENTS['ai.finished'].payload;
    const done = { status: 'ok', error: null, usage: null, truncated: false };
    for (const [runId, ok] of [
      ['r'.repeat(128), true],
      ['r'.repeat(129), false],
      ['', false],
    ] as const) {
      expect(complete.safeParse({ runId }).success, `complete ${runId.length}`).toBe(ok);
      expect(accepts('ai.cancel', { runId }), `cancel ${runId.length}`).toBe(ok);
      expect(delta.safeParse({ runId, text: 'x' }).success, `delta ${runId.length}`).toBe(ok);
      expect(finished.safeParse({ runId, ...done }).success, `finished ${runId.length}`).toBe(ok);
    }
  });

  it('finished says ok, error or cancelled, once, with usage and whether the answer was cut', () => {
    const finished = CORE_EVENTS['ai.finished'].payload;
    const base = { runId: 'r1', error: null, usage: { inputTokens: 10, outputTokens: 20 }, truncated: false };
    for (const status of ['ok', 'error', 'cancelled'])
      expect(finished.safeParse({ ...base, status }).success, status).toBe(true);
    expect(finished.safeParse({ ...base, status: 'running' }).success).toBe(false);
  });
});
