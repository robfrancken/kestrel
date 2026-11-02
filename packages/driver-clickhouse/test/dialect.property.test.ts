import type {
  CellValue,
  EditValue,
  FilterCondition,
  FilterGroup,
  ObjectRef,
  TableStructure,
} from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { createClickhouseDialect } from '../src/dialect';

// Plan §2.13, determinism: identical input gives byte-identical SQL however its objects were built, and every
// identifier is written as quoteIdentifier writes it. Inputs come from a seeded generator, so a failure reproduces.

function generator(seed: number) {
  let state = seed >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (n: number) => Math.floor(next() * n);
  const pick = <T>(items: readonly T[]): T => items[int(items.length)] as T;
  const text = () =>
    Array.from({ length: int(10) }, () => pick(['a', "'", '\\', '%', '_', '`', '🦄', '\u0000', ' '])).join(
      '',
    );
  const value = (depth = 0): CellValue => {
    switch (int(depth > 1 ? 7 : 8)) {
      case 0:
        return null;
      case 1:
        return next() < 0.5;
      case 2:
        return int(1_000_000) - 500_000;
      case 3:
        return text();
      case 4:
        return { $t: 'bigint', v: `9${int(1e9)}${int(1e9)}` };
      case 5:
        return { $t: 'decimal', v: `${int(1e6)}.${int(100)}` };
      case 6:
        return { $t: 'timestamp', v: '2026-10-28 18:04:56.123 +05:30', tz: true };
      default:
        return { $t: 'array', v: Array.from({ length: int(4) }, () => value(depth + 1)) };
    }
  };
  return { next, int, pick, text, value };
}

const COLUMNS = ['id', 'name', 'Weird `col`', 'back\\slash'];
const OPERATORS: FilterCondition['operator'][] = [
  'eq',
  'neq',
  'lt',
  'gte',
  'contains',
  'startsWith',
  'isEmpty',
  'in',
  'notIn',
  'between',
  'isTrue',
];
const ref: ObjectRef = { connectionId: '', database: 'd`b', schema: null, name: 't', kind: 'table' };

/** The same object with its keys in reverse order. */
const shuffled = <T>(value: T): T =>
  Array.isArray(value)
    ? (value.map(shuffled) as T)
    : value === null || typeof value !== 'object'
      ? value
      : (Object.fromEntries(
          Object.entries(value)
            .reverse()
            .map(([k, v]) => [k, shuffled(v)]),
        ) as T);

describe('dialect determinism', () => {
  it('gives byte-identical SQL for identical input, with every name quoted', () => {
    const dialect = createClickhouseDialect();
    for (let seed = 1; seed <= 300; seed++) {
      const g = generator(seed);
      const condition = (): FilterCondition => {
        const operator = g.pick(OPERATORS);
        const value =
          operator === 'contains' || operator === 'startsWith'
            ? g.text()
            : operator === 'in' || operator === 'notIn'
              ? Array.from({ length: 1 + g.int(3) }, () => g.value(2))
              : operator === 'between'
                ? [g.int(10), g.int(10)]
                : g.value(2);
        return {
          type: 'condition',
          id: `c${g.int(9)}`,
          enabled: g.next() < 0.9,
          column: g.pick(COLUMNS),
          operator,
          value,
        };
      };
      const filters: FilterGroup = {
        type: 'group',
        id: 'root',
        enabled: true,
        op: g.pick(['and', 'or'] as const),
        items: Array.from({ length: 1 + g.int(4) }, () => condition()),
      };
      const columns = COLUMNS.slice(0, 1 + g.int(4));
      const select = {
        ref,
        columns,
        filters,
        sort:
          g.next() < 0.5 ? [] : [{ column: g.pick(COLUMNS), direction: g.pick(['asc', 'desc'] as const) }],
        limit: g.int(1000),
        offset: g.int(1000),
      };
      const sql = dialect.select(select) as string;
      expect(dialect.select(shuffled(select))).toBe(sql);
      for (const name of columns) expect(sql).toContain(dialect.quoteIdentifier(name));
      expect(sql).toContain(dialect.qualify(ref));
      expect(dialect.count({ ref, filters: shuffled(filters) })).toBe(dialect.count({ ref, filters }));
      const values = Object.fromEntries(
        COLUMNS.map((c): [string, EditValue] => [c, g.next() < 0.1 ? { $default: true } : g.value()]),
      );
      const edits = {
        ref,
        structure: { ref } as TableStructure,
        keyColumns: ['id'],
        changes: [{ op: 'insert' as const, values }],
        returning: false,
      };
      expect(dialect.rowChanges(shuffled(structuredClone(edits)))).toEqual(dialect.rowChanges(edits));
      const literal = g.value();
      expect(dialect.literal(structuredClone(literal))).toBe(dialect.literal(literal));
    }
  });
});
