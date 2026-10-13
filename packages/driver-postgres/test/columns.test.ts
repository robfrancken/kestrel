import { describe, expect, it } from 'vitest';

import { ColumnResolver, type AttributeRow, type CatalogLookup, type TypeRow } from '../src/columns';
import { OID } from '../src/types';

const field = (name: string, dataTypeID: number, tableID = 0, columnID = 0) => ({
  name,
  dataTypeID,
  tableID,
  columnID,
});

const TYPES: TypeRow[] = [
  { oid: '90001', typname: 'suite_mood', typtype: 'e', typelem: '0', typbasetype: '0', typcategory: 'E' },
  { oid: '90002', typname: '_ft_mood', typtype: 'b', typelem: '90001', typbasetype: '0', typcategory: 'A' },
  { oid: '90003', typname: 'positive_int', typtype: 'd', typelem: '0', typbasetype: '23', typcategory: 'N' },
  { oid: '90004', typname: 'stamp', typtype: 'd', typelem: '0', typbasetype: '1184', typcategory: 'D' },
  { oid: '90005', typname: 'int4range', typtype: 'r', typelem: '0', typbasetype: '0', typcategory: 'R' },
];

const ATTRIBUTES: AttributeRow[] = [
  {
    table_oid: '500',
    attnum: '1',
    attname: 'id',
    attnotnull: 't',
    relname: 'suite_orders',
    nspname: 'public',
  },
  {
    table_oid: '500',
    attnum: '2',
    attname: 'note',
    attnotnull: 'f',
    relname: 'suite_orders',
    nspname: 'public',
  },
  { table_oid: '600', attnum: '1', attname: 'id', attnotnull: 't', relname: 'Weird', nspname: 'suite_other' },
];

function stub() {
  const calls = { types: [] as number[][], attributes: [] as number[][] };
  const lookup: CatalogLookup = {
    types(oids) {
      calls.types.push(oids);
      return Promise.resolve(TYPES);
    },
    attributes(tables) {
      calls.attributes.push(tables);
      return Promise.resolve(ATTRIBUTES.filter((row) => tables.includes(Number(row.table_oid))));
    },
  };
  return { lookup, calls };
}

describe('ColumnResolver', () => {
  it('describes built-in types without asking the server', async () => {
    const { lookup, calls } = stub();
    const resolver = new ColumnResolver(lookup);
    const { columns } = await resolver.describe(
      [field('a', OID.int4), field('b', OID.numeric), field('c', OID.textArray)],
      'shop',
    );
    expect(columns).toEqual([
      { name: 'a', typeName: 'int4', kind: 'number', nullable: null, source: null },
      { name: 'b', typeName: 'numeric', kind: 'decimal', nullable: null, source: null },
      { name: 'c', typeName: 'text[]', kind: 'array', nullable: null, source: null },
    ]);
    expect(calls).toEqual({ types: [], attributes: [] });
  });

  it('resolves enums, domains, arrays of user types and other types in one lookup, then caches them', async () => {
    const { lookup, calls } = stub();
    const resolver = new ColumnResolver(lookup);
    const fields = [
      field('mood', 90001),
      field('moods', 90002),
      field('n', 90003),
      field('at', 90004),
      field('r', 90005),
    ];
    const { columns, types } = await resolver.describe(fields, 'shop');
    expect(columns.map((c) => [c.typeName, c.kind])).toEqual([
      ['suite_mood', 'enum'],
      ['suite_mood[]', 'array'],
      ['positive_int', 'number'],
      ['stamp', 'timestamp'],
      ['int4range', 'other'],
    ]);
    expect(types[3]?.base).toBe('timestamptz');
    expect(calls.types).toHaveLength(1);
    await resolver.describe(fields, 'shop');
    expect(calls.types).toHaveLength(1);
  });

  it('resolves sources and nullability with one attribute lookup for all distinct tables', async () => {
    const { lookup, calls } = stub();
    const resolver = new ColumnResolver(lookup);
    const { columns } = await resolver.describe(
      [
        field('id', OID.int4, 500, 1),
        field('note', OID.text, 500, 2),
        field('x', OID.int4, 600, 1),
        field('k', OID.int4),
      ],
      'shop',
    );
    expect(calls.attributes).toEqual([[500, 600]]);
    expect(columns.map((c) => [c.source, c.nullable])).toEqual([
      [{ database: 'shop', schema: 'public', table: 'suite_orders', column: 'id' }, false],
      [{ database: 'shop', schema: 'public', table: 'suite_orders', column: 'note' }, true],
      [{ database: 'shop', schema: 'suite_other', table: 'Weird', column: 'id' }, false],
      [null, null],
    ]);
  });

  it('falls back to other for a type the server no longer has', async () => {
    const resolver = new ColumnResolver({
      types: () => Promise.resolve([]),
      attributes: () => Promise.resolve([]),
    });
    const { columns } = await resolver.describe([field('gone', 99999, 700, 3)], 'shop');
    expect(columns[0]).toEqual({
      name: 'gone',
      typeName: 'oid:99999',
      kind: 'other',
      nullable: null,
      source: null,
    });
  });
});
