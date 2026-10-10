import type { SchemaNode } from '@suite/contracts';
import type { FakeDriver } from '@suite/driver-api';
import { describe, expect, it } from 'vitest';

import { column, ddl, peopleTable, setupData, tableDef } from './setup';

// schema.search (spec 02 §5.8, acceptance criterion 9): fuzzy matching over a lazily built name index.

async function seeded(descriptor?: (fake: FakeDriver) => FakeDriver['descriptor']) {
  const setup = await setupData(descriptor ? { descriptor } : {});
  await setup.behindTheBack(
    ...ddl({ kind: 'createTable', table: peopleTable() }),
    ...ddl({ kind: 'createTable', table: tableDef('people_archive', [column('a')]) }),
    ...ddl({ kind: 'createTable', table: tableDef('orders', [column('a')]) }),
    ...ddl({ kind: 'createSchema', database: null, name: 'audit' }),
    ...ddl({ kind: 'createTable', table: tableDef('people_log', [column('a')], { schema: 'audit' }) }),
  );
  return setup;
}

const metaCount = (setup: Awaited<ReturnType<typeof seeded>>) =>
  setup.consoleEntries({ sessionKey: 'meta' }).length;

describe('schema.search', () => {
  it('returns ranked matches across the schemas of the current database, with highlights in ref.name', async () => {
    const setup = await seeded();
    const { items } = await setup.internals.schema.search('conn-1', 'people', undefined, 10);
    expect(items.map((i) => i.ref.name)).toEqual(['people', 'people_log', 'people_archive']);
    expect(items[0]).toMatchObject({
      ref: { connectionId: 'conn-1', schema: 'public', name: 'people', kind: 'table' },
      highlights: [0, 1, 2, 3, 4, 5],
    });
    const scores = items.map((i) => i.score);
    expect([...scores].sort((a, b) => b - a)).toEqual(scores);
  });

  it('matches fuzzily, case-insensitively', async () => {
    const setup = await seeded();
    const { items } = await setup.internals.schema.search('conn-1', 'ORD', undefined, 10);
    expect(items.map((i) => i.ref.name)).toEqual(['orders']);
    expect(items[0]?.highlights).toEqual([0, 1, 2]);
    const fuzzy = await setup.internals.schema.search('conn-1', 'pplarc', undefined, 10);
    expect(fuzzy.items.map((i) => i.ref.name)).toEqual(['people_archive']);
  });

  it('honours limit and kinds', async () => {
    const setup = await seeded();
    await expect(
      setup.internals.schema.search('conn-1', 'people', undefined, 1).then((r) => r.items.length),
    ).resolves.toBe(1);
    await expect(
      setup.internals.schema.search('conn-1', 'people', ['view'], 10).then((r) => r.items),
    ).resolves.toEqual([]);
  });

  it('returns nothing for a blank query', async () => {
    const setup = await seeded();
    await expect(setup.internals.schema.search('conn-1', '  ', undefined, 10)).resolves.toEqual({
      items: [],
    });
  });

  it('builds the index once, and again after invalidation', async () => {
    const setup = await seeded();
    await setup.internals.schema.search('conn-1', 'people', undefined, 10);
    const built = metaCount(setup);
    await setup.internals.schema.search('conn-1', 'orders', undefined, 10);
    expect(metaCount(setup)).toBe(built);
    await setup.behindTheBack(...ddl({ kind: 'createTable', table: tableDef('people_new', [column('a')]) }));
    setup.internals.schema.refresh('conn-1', { database: 'postgres', schema: 'public' });
    const { items } = await setup.internals.schema.search('conn-1', 'people_new', undefined, 10);
    expect(items[0]?.ref.name).toBe('people_new');
    expect(metaCount(setup)).toBeGreaterThan(built);
  });

  it('rejects NOT_FOUND when the connection is not open', async () => {
    const setup = await seeded();
    await setup.runtime.connections.close('conn-1', { id: 'c1', windowId: 'a' });
    await expect(setup.internals.schema.search('conn-1', 'x', undefined, 10)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('searches 10,000 objects in under 50 ms once the index is built', async () => {
    const many: SchemaNode[] = Array.from({ length: 10_000 }, (_, i) => ({
      ref: {
        connectionId: '',
        database: 'postgres',
        schema: 'public',
        name: `${['customer', 'invoice', 'order', 'product', 'shipment'][i % 5] ?? ''}_${i}_${(i * 7919) % 1000}`,
        kind: 'table',
      },
    }));
    const setup = await seeded((fake) => ({
      ...fake.descriptor,
      connect: async (params, signal) => {
        const session = await fake.descriptor.connect(params, signal);
        const objects = session.introspector.objects.bind(session.introspector);
        session.introspector.objects = (scope, kinds) =>
          scope.schema === 'public' || scope.schema === null ? Promise.resolve(many) : objects(scope, kinds);
        return session;
      },
    }));
    await setup.internals.schema.search('conn-1', 'warm', undefined, 50);
    const timings: number[] = [];
    // Best of three per query: a busy machine (parallel builds) can stall one run, but a real slowdown fails all three.
    for (const query of ['inv', 'order_42', 'shpmnt', 'customer_9999', 'x']) {
      let best = Number.POSITIVE_INFINITY;
      for (let attempt = 0; attempt < 3; attempt++) {
        const started = performance.now();
        const { items } = await setup.internals.schema.search('conn-1', query, undefined, 50);
        best = Math.min(best, performance.now() - started);
        expect(items.length).toBeLessThanOrEqual(50);
      }
      timings.push(best);
    }
    expect(Math.max(...timings)).toBeLessThan(50);
  });
});
