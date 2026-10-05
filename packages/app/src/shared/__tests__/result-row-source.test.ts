import { createMockCoreClient, CONNECTION_IDS } from '@suite/mock-core/testing';
import type { CoreClient } from '@suite/rpc';
import { describe, expect, it } from 'vitest';

import { createResultRowSource, gridColumns } from '../grid/result-row-source';

// WP 0.4 acceptance criterion 9, on the mock's huge 1,000,000-row result.

/** The client, with every results.rows call recorded (the RPC client's methods are proxies vi.spyOn can't wrap). */
function recording(core: CoreClient): { client: CoreClient; offsets: number[] } {
  const offsets: number[] = [];
  const results = {
    rows: (params: { resultId: string; offset: number; limit: number }) => {
      offsets.push(params.offset);
      return core.results.rows(params);
    },
    info: (params: { resultId: string }) => core.results.info(params),
  };
  const client = new Proxy(core, {
    get: (target, prop) =>
      prop === 'results' ? results : (target as unknown as Record<PropertyKey, unknown>)[prop],
  });
  return { client, offsets };
}

async function bigResult(core: CoreClient) {
  core.on(
    'prompt.request',
    (p) =>
      void core.prompts.respond({
        promptId: p.promptId,
        response: { kind: 'hostKey', decision: 'acceptOnce' },
      }),
  );
  await core.connections.open({ id: CONNECTION_IDS.prodEu });
  const page = await core.table.page({
    ref: {
      connectionId: CONNECTION_IDS.prodEu,
      database: 'shop',
      schema: 'public',
      name: 'big_events',
      kind: 'table',
    },
    filters: null,
    sort: [],
    offset: 0,
    limit: 100_000,
  });
  return page.result;
}

describe('createResultRowSource', () => {
  it('fetches windows lazily and serves cached rows synchronously', async () => {
    const core = createMockCoreClient({ scenario: 'huge' });
    const result = await bigResult(core);
    const { client, offsets } = recording(core);
    const source = createResultRowSource(client, result);
    expect(source.rowCount.value).toBe(100_000);
    expect(source.getRow(50_500)).toBeUndefined();
    await source.ensureRange(50_500, 50_540);
    expect(offsets).toContain(50_000);
    expect(source.getRow(50_500)?.[0]).toEqual({ $t: 'bigint', v: '50501' });
    expect(source.version.value).toBeGreaterThan(0);
    await new Promise((resolve) => setTimeout(resolve, 10));
    const calls = offsets.length;
    await source.ensureRange(50_510, 50_520);
    expect(offsets.length).toBe(calls);
    source.dispose();
  });

  it('prefetches the next window in the scroll direction', async () => {
    const core = createMockCoreClient({ scenario: 'huge' });
    const result = await bigResult(core);
    const { client, offsets } = recording(core);
    const source = createResultRowSource(client, result);
    await source.ensureRange(10_000, 10_050);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect([...offsets].sort((a, b) => a - b)).toEqual([10_000, 11_000]);
    await source.ensureRange(5_000, 5_050);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(offsets).toContain(4_000);
    source.dispose();
  });

  it('evicts the least recently used windows beyond the cache size', async () => {
    const core = createMockCoreClient({ scenario: 'huge' });
    const result = await bigResult(core);
    const source = createResultRowSource(core, result, { windowRows: 100, cacheRows: 300 });
    for (const start of [0, 1000, 2000, 3000]) await source.ensureRange(start, start + 10);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(source.getRow(3005)).toBeDefined();
    expect(source.getRow(5)).toBeUndefined();
    source.dispose();
  });

  it('grows rowCount with query.resultProgress and completes when the statement finishes', async () => {
    const core = createMockCoreClient({ scenario: 'huge' });
    await bigResult(core);
    let opened: Parameters<typeof createResultRowSource>[1] | null = null;
    let source: ReturnType<typeof createResultRowSource> | null = null;
    const finished = new Promise<void>((resolve) => core.on('query.runFinished', () => resolve()));
    core.on('query.resultOpened', ({ result }) => {
      opened = result;
      source = createResultRowSource(core, result);
    });
    await core.query.run({
      connectionId: CONNECTION_IDS.prodEu,
      sessionKey: 'tab:r',
      sql: 'SELECT * FROM big_events',
      sqlOffset: 0,
    });
    await finished;
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(opened).not.toBeNull();
    const s = source as unknown as ReturnType<typeof createResultRowSource>;
    expect(s.rowCount.value).toBe(1_000_000);
    expect(s.complete.value).toBe(true);
    await s.ensureRange(999_990, 1_000_000);
    expect(s.getRow(999_999)?.[0]).toEqual({ $t: 'bigint', v: '1000000' });
    s.dispose();
  }, 15_000);

  it('keys duplicate column names by position', () => {
    const column = { name: 'id', typeName: 'int4', kind: 'number' as const, nullable: false, source: null };
    expect(
      gridColumns({
        resultId: 'r',
        runId: null,
        statementIndex: null,
        columns: [column, column],
        rowCount: 0,
        complete: true,
        truncated: false,
        editable: null,
        notEditableReason: null,
      }).map((c) => c.key),
    ).toEqual(['id', 'id#1']);
  });
});
