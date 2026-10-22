import { suiteError, type ObjectRef, type TableStructure } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { buildModel, tableKey } from '../model/model';
import { loadRelated, neighbourhood, type TableSource } from '../model/related';
import { linked, POSTGRES_SCOPE, postgresShop, structure } from './fixtures';

// "Show related tables" (WP 5.8 plan §2.2): the tables a key links to one table, both ways, up to three hops, read one
// hop at a time, so a schema too big to draw whole still shows one table's neighbourhood.

const key = (name: string, schema = 'public') => tableKey({ database: 'shop', schema, name });
const names = (keys: Iterable<string>) => [...keys].map((k) => (JSON.parse(k) as string[])[2]).sort();

describe('neighbourhood', () => {
  const model = buildModel(postgresShop, POSTGRES_SCOPE, true);

  it('follows keys both ways, one hop per depth', () => {
    expect(names(neighbourhood(model, key('coupons'), 1))).toEqual(['coupons', 'orders']);
    expect(names(neighbourhood(model, key('coupons'), 2))).toEqual([
      'coupons',
      'customers',
      'customers',
      'orders',
    ]);
    expect(names(neighbourhood(model, key('coupons'), 3))).toEqual([
      'coupons',
      'customers',
      'customers',
      'orders',
      'passports',
      'user_profiles',
    ]);
  });

  it('includes a self-referencing table once, and a table alone is its own neighbourhood', () => {
    expect(names(neighbourhood(model, key('categories'), 3))).toEqual(['categories']);
    expect(names(neighbourhood(model, key('notes'), 2))).toEqual(['notes']);
  });
});

/** A source over the fixtures that records each read and how many run at once. */
function source(structures: TableStructure[], delayMs = 1) {
  const byKey = new Map(structures.map((s) => [tableKey(s.ref), s]));
  const reads: string[] = [];
  let running = 0;
  let mostAtOnce = 0;
  const src: TableSource = {
    async table(ref: ObjectRef) {
      reads.push(ref.name);
      running += 1;
      mostAtOnce = Math.max(mostAtOnce, running);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      running -= 1;
      const found = byKey.get(tableKey(ref));
      if (!found) throw suiteError('NOT_FOUND', `table "${ref.name}" not found`);
      return found;
    },
  };
  return { src, reads, mostAtOnce: () => mostAtOnce };
}

const start = (name: string): ObjectRef => ({
  connectionId: 'c1',
  database: 'shop',
  schema: 'public',
  name,
  kind: 'table',
});
const options = (depth: 1 | 2 | 3, limit = 500) => ({
  depth,
  limit,
  hasSchemas: true,
  signal: new AbortController().signal,
});

describe('loadRelated', () => {
  const shop = linked(postgresShop);

  it('reads the start table and its neighbours to the depth asked for, each once', async () => {
    const { src, reads } = source(shop);
    const one = await loadRelated(src, start('customers'), options(1));
    expect(one.structures.map((s) => s.ref.name).sort()).toEqual([
      'customers',
      'orders',
      'passports',
      'user_profiles',
    ]);
    expect(one.limited).toBe(false);
    expect(reads.sort()).toEqual(['customers', 'orders', 'passports', 'user_profiles']);
  });

  it('goes further at depth 2, and leaves a neighbour it can’t read out (the model draws it as a stub)', async () => {
    const { src, reads } = source(shop);
    const two = await loadRelated(src, start('customers'), options(2));
    // orders links on to coupons, and to audit.customers, which this source doesn't have.
    expect(two.structures.map((s) => s.ref.name).sort()).toEqual([
      'coupons',
      'customers',
      'orders',
      'passports',
      'user_profiles',
    ]);
    expect(reads.filter((name) => name === 'customers')).toHaveLength(2); // public.customers and audit.customers
  });

  it('terminates on a cycle and on a self-reference', async () => {
    const cycle = linked([
      structure('a', {
        columns: ['id', 'b_id'],
        primaryKey: ['id'],
        foreignKeys: [{ columns: ['b_id'], referencedTable: 'b', referencedColumns: ['id'] }],
      }),
      structure('b', {
        columns: ['id', 'a_id'],
        primaryKey: ['id'],
        foreignKeys: [{ columns: ['a_id'], referencedTable: 'a', referencedColumns: ['id'] }],
      }),
    ]);
    const { src, reads } = source(cycle);
    expect((await loadRelated(src, start('a'), options(3))).structures).toHaveLength(2);
    expect(reads.sort()).toEqual(['a', 'b']);
    const self = source(shop);
    expect((await loadRelated(self.src, start('categories'), options(3))).structures).toHaveLength(1);
  });

  it('stops at the limit and says so', async () => {
    const { src } = source(shop);
    const capped = await loadRelated(src, start('customers'), options(3, 3));
    expect(capped.structures).toHaveLength(3);
    expect(capped.limited).toBe(true);
  });

  it('reads at most 4 tables at once', async () => {
    const hub = structure('hub', { columns: ['id'], primaryKey: ['id'] });
    const spokes = Array.from({ length: 12 }, (_, i) =>
      structure(`spoke_${i}`, {
        columns: ['id', 'hub_id'],
        primaryKey: ['id'],
        foreignKeys: [{ columns: ['hub_id'], referencedTable: 'hub', referencedColumns: ['id'] }],
      }),
    );
    const { src, mostAtOnce } = source(linked([hub, ...spokes]), 5);
    expect((await loadRelated(src, start('hub'), options(1))).structures).toHaveLength(13);
    expect(mostAtOnce()).toBe(4);
  });

  it('fails when the start table can’t be read', async () => {
    const { src } = source(shop);
    await expect(loadRelated(src, start('missing'), options(1))).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('rejects CANCELLED once aborted, and starts no further reads', async () => {
    const { src, reads } = source(shop, 5);
    const controller = new AbortController();
    const loading = loadRelated(src, start('customers'), { ...options(3), signal: controller.signal });
    controller.abort();
    await expect(loading).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(reads).toEqual(['customers']);
    const aborted = new AbortController();
    aborted.abort();
    await expect(
      loadRelated(src, start('customers'), { ...options(1), signal: aborted.signal }),
    ).rejects.toMatchObject({
      code: 'CANCELLED',
    });
    expect(reads).toEqual(['customers']);
  });
});
