import { describe, expect, it } from 'vitest';

import {
  buildStructure,
  prettySize,
  triggerTiming,
  typeModifiers,
  type TableCatalog,
} from '../src/introspect/table';

// TableStructure from fixed catalog rows (no server).

describe('typeModifiers', () => {
  it('reads length, precision and scale the way format_type does', () => {
    expect(typeModifiers('varchar', 104)).toEqual({ length: 100, precision: null, scale: null });
    expect(typeModifiers('bpchar', 14)).toEqual({ length: 10, precision: null, scale: null });
    expect(typeModifiers('numeric', ((12 << 16) | 2) + 4)).toEqual({ length: null, precision: 12, scale: 2 });
    // Postgres 15: numeric(5, -2)
    expect(typeModifiers('numeric', ((5 << 16) | (-2 & 0x7ff)) + 4)).toEqual({
      length: null,
      precision: 5,
      scale: -2,
    });
    expect(typeModifiers('timestamptz', 3)).toEqual({ length: null, precision: 3, scale: null });
    expect(typeModifiers('varchar', -1)).toEqual({ length: null, precision: null, scale: null });
    expect(typeModifiers('int4', -1)).toEqual({ length: null, precision: null, scale: null });
  });
});

describe('triggerTiming', () => {
  it('decodes tgtype bits', () => {
    expect(triggerTiming(1 | 2 | 4 | 16)).toEqual({
      timing: 'BEFORE',
      events: ['INSERT', 'UPDATE'],
      forEachRow: true,
    });
    expect(triggerTiming(8 | 32)).toEqual({
      timing: 'AFTER',
      events: ['DELETE', 'TRUNCATE'],
      forEachRow: false,
    });
    expect(triggerTiming(64 | 1 | 4)).toEqual({ timing: 'INSTEAD OF', events: ['INSERT'], forEachRow: true });
  });
});

describe('prettySize', () => {
  it('matches pg_size_pretty', () => {
    expect(prettySize(8192)).toBe('8192 bytes');
    expect(prettySize(10240)).toBe('10 kB');
    expect(prettySize(24 * 1024 * 1024)).toBe('24 MB');
  });
});

describe('buildStructure', () => {
  const catalog: TableCatalog = {
    relation: {
      oid: '1',
      schema: 'public',
      name: 'orders',
      relkind: 'r',
      isPartition: false,
      persistence: 'p',
      owner: 'postgres',
      tablespace: null,
      comment: 'Orders',
      reltuples: 41.6,
      partitionKey: null,
      partitionBound: null,
      parentSchema: null,
      parentName: null,
      totalBytes: '16384',
      definition: null,
      options: null,
      foreignServer: null,
      foreignOptions: null,
    },
    columns: [
      {
        num: 1,
        name: 'id',
        dataType: 'integer',
        typname: 'int4',
        elementType: null,
        typmod: -1,
        notNull: true,
        default: "nextval('orders_id_seq'::regclass)",
        identity: '',
        generated: '',
        collation: null,
        collationSql: null,
        comment: null,
        enumValues: null,
      },
      {
        num: 2,
        name: 'customer_id',
        dataType: 'integer',
        typname: 'int4',
        elementType: null,
        typmod: -1,
        notNull: false,
        default: null,
        identity: '',
        generated: '',
        collation: null,
        collationSql: null,
        comment: 'who',
        enumValues: null,
      },
      {
        num: 4,
        name: 'tags',
        dataType: 'character varying(20)[]',
        typname: '_varchar',
        elementType: 'varchar',
        typmod: 24,
        notNull: false,
        default: null,
        identity: '',
        generated: '',
        collation: 'C',
        collationSql: '"C"',
        comment: null,
        enumValues: null,
      },
      {
        num: 5,
        name: 'mood',
        dataType: 'mood',
        typname: 'mood',
        elementType: null,
        typmod: -1,
        notNull: false,
        default: null,
        identity: '',
        generated: 's',
        collation: null,
        collationSql: null,
        comment: null,
        enumValues: ['sad', 'happy'],
      },
    ],
    constraints: [
      {
        name: 'orders_customer_fkey',
        type: 'f',
        definition: 'FOREIGN KEY …',
        expression: null,
        columns: ['customer_id'],
        refSchema: 'public',
        refTable: 'customers',
        refColumns: ['id'],
        onUpdate: 'a',
        onDelete: 'c',
        inherited: false,
      },
      {
        name: 'orders_pkey',
        type: 'p',
        definition: 'PRIMARY KEY (id)',
        expression: null,
        columns: ['id'],
        refSchema: null,
        refTable: null,
        refColumns: [],
        onUpdate: ' ',
        onDelete: ' ',
        inherited: false,
      },
      {
        name: 'orders_id_check',
        type: 'c',
        definition: 'CHECK ((id > 0))',
        expression: '(id > 0)',
        columns: ['id'],
        refSchema: null,
        refTable: null,
        refColumns: [],
        onUpdate: ' ',
        onDelete: ' ',
        inherited: false,
      },
    ],
    indexes: [
      {
        name: 'orders_lower_idx',
        unique: false,
        primary: false,
        method: 'btree',
        where: '(id > 10)',
        definition: 'CREATE INDEX …',
        ordered: true,
        columns: [
          { name: null, expression: 'lower(tags[1])', desc: false },
          { name: 'id', expression: null, desc: true },
        ],
        constraint: false,
        inherited: false,
      },
      {
        name: 'orders_tags_gin',
        unique: false,
        primary: false,
        method: 'gin',
        where: null,
        definition: 'CREATE INDEX …',
        ordered: false,
        columns: [{ name: 'tags', expression: null, desc: false }],
        constraint: false,
        inherited: false,
      },
    ],
    triggers: [
      { name: 't', type: 1 | 2 | 4, definition: 'CREATE TRIGGER t …', enabled: false, inherited: false },
    ],
    referencedBy: [{ schema: 'public', table: 'items', name: 'items_order_fkey', columns: ['order_id'] }],
    sequences: [
      {
        column: 'id',
        schema: 'public',
        name: 'orders_id_seq',
        type: 'integer',
        start: '1',
        increment: '1',
        min: '1',
        max: '2147483647',
        cache: '1',
        cycle: false,
      },
    ],
  };

  it('maps columns, keys, indexes, triggers and info', () => {
    const s = buildStructure('shop', catalog);
    expect(s.ref).toEqual({
      connectionId: '',
      database: 'shop',
      schema: 'public',
      name: 'orders',
      kind: 'table',
    });
    expect(s.primaryKey).toEqual(['id']);
    expect(s.columns.map((c) => [c.name, c.baseType, c.autoIncrement, c.isPrimaryKey])).toEqual([
      ['id', 'int4', true, true],
      ['customer_id', 'int4', false, false],
      ['tags', 'varchar[]', false, false],
      ['mood', 'mood', false, false],
    ]);
    expect(s.columns[1]).toMatchObject({
      nullable: true,
      comment: 'who',
      foreignKey: { schema: 'public', table: 'customers', column: 'id' },
    });
    expect(s.columns[2]).toMatchObject({ length: 20, collation: 'C', ordinal: 4 });
    expect(s.columns[3]).toMatchObject({ enumValues: ['sad', 'happy'], generated: null, default: null });
    expect(s.foreignKeys).toEqual([
      {
        name: 'orders_customer_fkey',
        columns: ['customer_id'],
        referencedSchema: 'public',
        referencedTable: 'customers',
        referencedColumns: ['id'],
        onUpdate: 'noAction',
        onDelete: 'cascade',
      },
    ]);
    expect(s.checks).toEqual([{ name: 'orders_id_check', expression: '(id > 0)' }]);
    expect(s.uniques).toEqual([]);
    expect(s.indexes[0]).toEqual({
      name: 'orders_lower_idx',
      columns: [
        { name: null, expression: 'lower(tags[1])', order: 'asc' },
        { name: 'id', expression: null, order: 'desc' },
      ],
      unique: false,
      primary: false,
      method: 'btree',
      where: '(id > 10)',
    });
    expect(s.indexes[1]?.columns[0]?.order).toBeNull();
    expect(s.triggers).toEqual([
      { name: 't', timing: 'BEFORE', events: ['INSERT'], definition: 'CREATE TRIGGER t …', enabled: false },
    ]);
    expect(s.info).toEqual({
      owner: 'postgres',
      tablespace: 'pg_default',
      persistence: 'permanent',
      totalSize: '16 kB',
      totalBytes: '16384',
      rowEstimate: '42',
    });
    expect(s.comment).toBe('Orders');
    expect(s.definition).toBeNull();
  });
});
