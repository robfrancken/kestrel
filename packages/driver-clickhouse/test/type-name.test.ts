import { describe, expect, it } from 'vitest';

import { baseOf, isNullable, parseType } from '../src/type-name';

// Plan §2.7: ClickHouse type names as a tree, capped, and `unknown` when unreadable.

describe('parseType', () => {
  it('reads every scalar type', () => {
    for (const [name, kind] of [
      ['Int8', 'int'],
      ['UInt256', 'int'],
      ['Float32', 'float'],
      ['BFloat16', 'float'],
      ['Decimal(38, 18)', 'decimal'],
      ['Decimal64(4)', 'decimal'],
      ['Bool', 'bool'],
      ['String', 'string'],
      ['FixedString(4)', 'string'],
      ['UUID', 'uuid'],
      ['Date', 'date'],
      ['Date32', 'date'],
      ['DateTime', 'datetime'],
      ['Time64(3)', 'time'],
      ["Enum8('a' = 1, 'b' = -2)", 'enum'],
      ['IPv6', 'ip'],
      ['Nothing', 'nothing'],
      ['Dynamic', 'variant'],
      ['Variant(String, UInt64)', 'variant'],
      ['AggregateFunction(sum, UInt64)', 'other'],
      ['IntervalDay', 'other'],
      ['Point', 'json'],
      ['MultiPolygon', 'json'],
    ] as const)
      expect(parseType(name).kind, name).toBe(kind);
    expect(parseType('Int64')).toEqual({ kind: 'int', bits: 64, name: 'Int64' });
    expect(parseType('FixedString(16)')).toEqual({ kind: 'string', fixed: true });
  });

  it('reads time zones from DateTime and DateTime64', () => {
    expect(parseType("DateTime('America/St_Johns')")).toMatchObject({
      kind: 'datetime',
      zone: 'America/St_Johns',
    });
    expect(parseType("DateTime64(9, 'Asia/Kolkata')")).toMatchObject({
      kind: 'datetime',
      zone: 'Asia/Kolkata',
    });
    expect(parseType('DateTime64(3)')).toMatchObject({ kind: 'datetime', zone: null });
  });

  it('reads wrappers and nesting', () => {
    const type = parseType('Array(Tuple(a Nullable(UInt64), b Map(String, Array(Decimal(9, 2)))))');
    expect(type).toMatchObject({
      kind: 'array',
      of: {
        kind: 'json',
        name: 'Tuple(a Nullable(UInt64), b Map(String, Array(Decimal(9, 2))))',
        of: [
          { kind: 'nullable', of: { kind: 'int', bits: 64 } },
          {
            kind: 'json',
            name: 'Map(String, Array(Decimal(9, 2)))',
            of: [{ kind: 'string' }, { kind: 'array' }],
          },
        ],
      },
    });
    const low = parseType('LowCardinality(Nullable(String))');
    expect(isNullable(low)).toBe(true);
    expect(baseOf(low)).toEqual({ kind: 'string', fixed: false });
    expect(isNullable(parseType('Array(Nullable(UInt8))'))).toBe(false);
    expect(parseType('SimpleAggregateFunction(max, UInt64)')).toMatchObject({ kind: 'int', bits: 64 });
    expect(parseType('Nested(a UInt8, `b c` String)').kind).toBe('json');
  });

  it('reads JSON whatever its arguments, and anything else unreadable as unknown', () => {
    expect(parseType('JSON(max_dynamic_paths = 10, a.b UInt32, SKIP c)').kind).toBe('json');
    expect(parseType("Object('json')").kind).toBe('json');
    for (const name of [
      '',
      'Array(',
      'Array(UInt8',
      'Array(UInt8))',
      'Strange',
      'Array(Weird)',
      'Nullable()',
    ])
      expect(baseOf(parseType(name)).kind === 'unknown' || parseType(name).kind === 'array', name).toBe(true);
    expect(parseType('Strange')).toEqual({ kind: 'unknown', name: 'Strange' });
    expect(parseType('Array(UInt8')).toEqual({ kind: 'unknown', name: 'Array(UInt8' });
  });

  it('caps depth at 32 and length at 64 KB', () => {
    const nested = (depth: number) => `${'Array('.repeat(depth)}UInt8${')'.repeat(depth)}`;
    expect(parseType(nested(32)).kind).toBe('array');
    expect(parseType(nested(33)).kind).toBe('unknown');
    expect(parseType(`Enum8(${"'a' = 1, ".repeat(8000)}'b' = 2)`).kind).toBe('unknown');
  });
});
