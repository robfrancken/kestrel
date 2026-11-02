import type { ObjectRef } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { catalogFake } from './support/catalog';
import { connected } from './sessions';

// Plan §2.14: a table's structure from system.tables, system.columns and system.data_skipping_indices.

const ref = (name: string, kind: ObjectRef['kind'] = 'table'): ObjectRef => ({
  connectionId: '',
  database: 'shop',
  schema: null,
  name,
  kind,
});

describe('ClickhouseIntrospector.table', () => {
  it('reads columns: types, nullability, defaults, computed columns and comments', async () => {
    const session = await connected(catalogFake());
    const orders = await session.introspector.table(ref('orders'));
    const byName = Object.fromEntries(orders.columns.map((c) => [c.name, c]));
    expect(byName.id).toMatchObject({
      ordinal: 1,
      dataType: 'Int32',
      baseType: 'Int32',
      nullable: false,
      isPrimaryKey: true,
      default: null,
      generated: null,
    });
    expect(byName.created).toMatchObject({ default: 'today()', generated: null });
    expect(byName.total).toMatchObject({ baseType: 'Decimal', precision: 10, scale: 2 });
    expect(byName.note).toMatchObject({ nullable: true, comment: 'free text', baseType: 'String' });
    expect(byName.total_x2).toMatchObject({
      generated: { expression: 'total * 2', stored: true },
      default: null,
    });
    expect(byName.label).toMatchObject({
      generated: { expression: "concat('#', toString(id))", stored: false },
    });
    expect(byName.scratch).toMatchObject({ default: null, generated: null });
    expect(byName.state).toMatchObject({ nullable: true, baseType: 'Enum8', enumValues: ['new', "it's"] });
    expect(byName.code).toMatchObject({ baseType: 'FixedString', length: 4 });
    expect(
      orders.columns.every((c) => c.foreignKey === null && c.autoIncrement === false && c.collation === null),
    ).toBe(true);
  });

  it('reads the primary key as not unique, the skipping indexes, the checks and the comment', async () => {
    const session = await connected(catalogFake());
    const orders = await session.introspector.table(ref('orders'));
    expect(orders.primaryKey).toEqual(['customer_id', 'id']);
    expect(orders.indexes).toEqual([
      {
        name: 'ix',
        columns: [
          { name: 'customer_id', expression: null, order: null },
          { name: 'created', expression: null, order: null },
        ],
        unique: false,
        primary: false,
        method: 'minmax',
        where: null,
      },
      {
        name: 'ix_expr',
        columns: [{ name: null, expression: 'lower(note)', order: null }],
        unique: false,
        primary: false,
        method: 'bloom_filter',
        where: null,
      },
    ]);
    expect(orders.checks).toEqual([
      { name: 'orders_total_positive', expression: 'total >= 0' },
      { name: 'orders_id', expression: '(id > 0) AND (id < 1000000)' },
    ]);
    expect(orders).toMatchObject({
      comment: 'Orders',
      uniques: [],
      foreignKeys: [],
      referencedBy: [],
      triggers: [],
      definition: null,
    });
    expect(orders.info).toMatchObject({
      Engine: 'MergeTree',
      'Primary key': 'customer_id, id (not unique; it orders and indexes the data)',
      'Sorting key': 'customer_id, id',
      'Partition key': 'toYYYYMM(created)',
      TTL: 'created + toIntervalDay(30)',
      Rows: '1234',
      Size: '2.0 KiB',
      Modified: '2026-10-28T12:00:00Z',
      'Index ix': 'minmax, granularity 1',
      'Ephemeral columns': 'scratch',
    });
  });

  it('reports no key for a Log table, and a view’s definition', async () => {
    const session = await connected(catalogFake());
    const nokey = await session.introspector.table(ref('nokey'));
    expect(nokey).toMatchObject({ primaryKey: null, uniques: [], indexes: [], comment: null });
    const view = await session.introspector.table(ref('v', 'view'));
    expect(view).toMatchObject({ definition: 'SELECT 1 AS a', ref: { kind: 'view', name: 'v' } });
    const mv = await session.introspector.table(ref('mv', 'materializedView'));
    expect(mv.ref.kind).toBe('materializedView');
  });

  it('is NOT_FOUND for a table that isn’t there', async () => {
    const session = await connected(catalogFake());
    await expect(session.introspector.table(ref('missing'))).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('gives tables() the same structures table() gives', async () => {
    const session = await connected(catalogFake());
    const all = (await session.introspector.tables?.({ database: 'shop', schema: null })) ?? [];
    for (const structure of all) expect(structure).toEqual(await session.introspector.table(structure.ref));
  });
});
