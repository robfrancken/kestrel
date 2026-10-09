import { describe, expect, it } from 'vitest';

import { columnMetas, kindOfDeclared } from '../src/columns';
import { cellValue, mapRow } from '../src/values';

// Value mapping and column kinds (WP 1.3 item 3, spec 02 §2.5 and §7.3).

describe('cellValue', () => {
  it('keeps safe integers as numbers and tags the rest as bigint', () => {
    expect(cellValue(42n, 'number')).toBe(42);
    expect(cellValue(-(2n ** 53n - 1n), 'number')).toBe(-(2 ** 53 - 1));
    expect(cellValue(2n ** 53n, 'number')).toEqual({ $t: 'bigint', v: '9007199254740992' });
    expect(cellValue(-(2n ** 63n), 'bigint')).toEqual({ $t: 'bigint', v: '-9223372036854775808' });
  });

  it('keeps reals as numbers, and infinities as text', () => {
    expect(cellValue(1.5, 'number')).toBe(1.5);
    expect(cellValue(Number.POSITIVE_INFINITY, 'number')).toEqual({
      $t: 'other',
      v: 'Infinity',
      typeName: 'REAL',
    });
    expect(cellValue(Number.NEGATIVE_INFINITY, 'number')).toEqual({
      $t: 'other',
      v: '-Infinity',
      typeName: 'REAL',
    });
  });

  it('keeps text as text, and NULL as null', () => {
    expect(cellValue('héllo', 'text')).toBe('héllo');
    expect(cellValue('', 'text')).toBe('');
    expect(cellValue(null, 'text')).toBeNull();
  });

  it('keeps every byte of a BLOB', () => {
    const bytes = Buffer.from(Array.from({ length: 100 }, (_, i) => i));
    expect(cellValue(bytes, 'binary')).toEqual({ $t: 'bytes', base64: bytes.toString('base64') });
    expect(cellValue(new Uint8Array([0xde, 0xad]), 'other')).toEqual({ $t: 'bytes', base64: '3q0=' });
  });

  it('tags text in date, time, timestamp and JSON columns, and leaves numbers alone', () => {
    expect(cellValue('2026-09-30', 'date')).toEqual({ $t: 'date', v: '2026-09-30' });
    expect(cellValue('13:45:00.123', 'time')).toEqual({ $t: 'time', v: '13:45:00.123' });
    expect(cellValue('2026-09-30 13:45:00', 'timestamp')).toEqual({
      $t: 'timestamp',
      v: '2026-09-30 13:45:00',
      tz: false,
    });
    expect(cellValue('2026-09-30T13:45:00Z', 'timestamp')).toEqual({
      $t: 'timestamp',
      v: '2026-09-30T13:45:00Z',
      tz: true,
    });
    expect(cellValue('2026-09-30 13:45:00+02:00', 'timestamp')).toMatchObject({ tz: true });
    expect(cellValue('{"a":1}', 'json')).toEqual({ $t: 'json', v: '{"a":1}' });
    expect(cellValue(1_700_000_000n, 'timestamp')).toBe(1_700_000_000);
  });

  it('turns 0 and 1 in boolean columns into false and true, and leaves other values alone', () => {
    expect(cellValue(1n, 'boolean')).toBe(true);
    expect(cellValue(0n, 'boolean')).toBe(false);
    expect(cellValue(2n, 'boolean')).toBe(2);
    expect(cellValue('yes', 'boolean')).toBe('yes');
  });

  it('maps a row column by column', () => {
    expect(mapRow([1n, 'a', null], ['number', 'text', 'text'])).toEqual([1, 'a', null]);
  });
});

describe('kindOfDeclared', () => {
  it.each([
    ['INTEGER', 'number'],
    ['int', 'number'],
    ['TINYINT', 'number'],
    ['BIGINT', 'bigint'],
    ['UNSIGNED BIG INT', 'bigint'],
    ['INT8', 'bigint'],
    ['VARCHAR(255)', 'text'],
    ['NCHAR(10)', 'text'],
    ['CLOB', 'text'],
    ['TEXT', 'text'],
    ['BLOB', 'binary'],
    ['REAL', 'number'],
    ['DOUBLE PRECISION', 'number'],
    ['FLOAT', 'number'],
    ['NUMERIC', 'number'],
    ['DECIMAL(10,5)', 'number'],
    ['BOOLEAN', 'boolean'],
    ['bool', 'boolean'],
    ['DATE', 'date'],
    ['DATETIME', 'timestamp'],
    ['TIMESTAMP', 'timestamp'],
    ['TIME', 'time'],
    ['JSON', 'json'],
    ['UUID', 'uuid'],
  ] as const)('%s → %s', (declared, kind) => {
    expect(kindOfDeclared(declared)).toBe(kind);
  });

  it('reports no kind when nothing is declared', () => {
    expect(kindOfDeclared(null)).toBeNull();
    expect(kindOfDeclared('')).toBeNull();
  });
});

describe('columnMetas', () => {
  it('builds metadata from stmt.columns(): kind, type name and source', () => {
    const metas = columnMetas(
      [
        { name: 'id', column: 'id', table: 'users', database: 'main', type: 'INTEGER' },
        { name: 'label', column: 'name', table: 'users', database: 'main', type: 'TEXT' },
      ],
      undefined,
    );
    expect(metas).toEqual([
      {
        name: 'id',
        typeName: 'INTEGER',
        kind: 'number',
        nullable: null,
        source: { database: null, schema: null, table: 'users', column: 'id' },
      },
      {
        name: 'label',
        typeName: 'TEXT',
        kind: 'text',
        nullable: null,
        source: { database: null, schema: null, table: 'users', column: 'name' },
      },
    ]);
  });

  it('takes an expression column kind from the first row, with no source', () => {
    const expr = (name: string) => ({ name, column: null, table: null, database: null, type: null });
    const metas = columnMetas(
      [expr('i'), expr('r'), expr('t'), expr('b'), expr('n'), expr('missing')],
      [1n, 1.5, 'x', Buffer.from('a'), null],
    );
    expect(metas.map((m) => [m.kind, m.typeName, m.source])).toEqual([
      ['number', 'INTEGER', null],
      ['number', 'REAL', null],
      ['text', 'TEXT', null],
      ['binary', 'BLOB', null],
      ['other', '', null],
      ['other', '', null],
    ]);
  });

  it('infers a table column with no declared type from the first row too, keeping its source', () => {
    const [meta] = columnMetas([{ name: 'a', column: 'a', table: 't', database: 'main', type: null }], [5n]);
    expect(meta).toMatchObject({ kind: 'number', typeName: 'INTEGER', source: { table: 't', column: 'a' } });
  });
});
