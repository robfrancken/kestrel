import type {
  CellValue,
  EditValue,
  FilterCondition,
  FilterGroup,
  RowChange,
  TableStructure,
} from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { createSqlserverDialect } from '../src/dialect';

// Property test (WP 5.3 plan Task 4.1): identical input gives byte-identical SQL however the input objects were
// built, and every identifier is bracketed. Inputs come from a seeded generator, so a failure always reproduces.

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
  const text = (): string =>
    Array.from({ length: int(12) }, () =>
      pick(['a', 'Z', "'", '"', ']', '[', '%', '_', ' ', '🦄', '表', ';', '-']),
    ).join('');
  const value = (): CellValue => {
    switch (int(8)) {
      case 0:
        return null;
      case 1:
        return next() < 0.5;
      case 2:
        return int(1_000_000) - 500_000;
      case 3:
        return text();
      case 4:
        return { $t: 'bigint', v: `${int(2) ? '-' : ''}9${int(1e9)}${int(1e9)}` };
      case 5:
        return { $t: 'decimal', v: `${int(1e6)}.${int(100)}` };
      case 6:
        return { $t: 'timestamp', v: '2026-10-28 12:34:56.5', tz: false };
      default:
        return { $t: 'binary', size: 2, hex: 'beef' };
    }
  };
  return { next, int, pick, text, value };
}

const COLUMNS = ['id', 'name', 'Weird ]col[', 'n'];
const OPERATORS: FilterCondition['operator'][] = [
  'eq',
  'neq',
  'lt',
  'gte',
  'contains',
  'startsWith',
  'isNull',
  'isEmpty',
  'in',
  'notIn',
  'between',
  'isTrue',
];

function shuffled<T>(value: T): T {
  if (Array.isArray(value)) return value.map(shuffled) as T;
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value)
      .reverse()
      .map(([k, v]) => [k, shuffled(v)]),
  ) as T;
}

const structure = {
  ref: { connectionId: '', database: 'db', schema: 'app', name: 't', kind: 'table' },
  columns: COLUMNS.map((name, i) => ({
    name,
    ordinal: i + 1,
    dataType: 'nvarchar(50)',
    identity: null,
    autoIncrement: false,
    generated: null,
  })),
  triggers: [],
} as unknown as TableStructure;

describe('dialect determinism', () => {
  it('gives byte-identical SQL for identical input, with every identifier bracketed', () => {
    const dialect = createSqlserverDialect();
    for (let seed = 1; seed <= 300; seed++) {
      const g = generator(seed);
      const condition = (): FilterCondition => {
        const operator = g.pick(OPERATORS);
        const value =
          operator === 'contains' || operator === 'startsWith'
            ? g.text()
            : operator === 'in' || operator === 'notIn'
              ? Array.from({ length: g.int(4) }, () => g.value())
              : operator === 'between'
                ? [g.int(10), g.int(10)]
                : g.value();
        return {
          type: 'condition',
          id: `c${g.int(99)}`,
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
        items: Array.from({ length: g.int(5) }, () => condition()),
      };
      const columns = g.next() < 0.5 ? null : COLUMNS.slice(0, 1 + g.int(4));
      const select = {
        ref: structure.ref,
        columns,
        filters,
        sort: [{ column: g.pick(COLUMNS), direction: g.pick(['asc', 'desc'] as const) }],
        limit: 1 + g.int(1000),
        offset: g.int(1000),
      };
      const values = (): Record<string, EditValue> =>
        Object.fromEntries(
          COLUMNS.filter(() => g.next() < 0.6).map((c) => [
            c,
            g.next() < 0.1 ? { $default: true } : g.value(),
          ]),
        );
      const changes: RowChange[] = [
        { op: 'insert', values: values() },
        { op: 'update', key: { id: g.int(100) }, set: { ...values(), name: g.text() } },
        { op: 'delete', key: { id: g.int(100), name: g.text() } },
      ];
      const edits = {
        ref: structure.ref,
        structure,
        keyColumns: ['id', 'name'],
        changes,
        returning: g.next() < 0.5,
      };

      const sql = dialect.select(select);
      expect(dialect.select(shuffled(select))).toBe(sql);
      for (const name of columns ?? []) expect(sql).toContain(`[${name.replaceAll(']', ']]')}]`);
      expect(dialect.count({ ref: structure.ref, filters: shuffled(filters) })).toBe(
        dialect.count({ ref: structure.ref, filters }),
      );
      expect(dialect.rowChanges(shuffled(structuredClone(edits)))).toEqual(dialect.rowChanges(edits));
      const literal = g.value();
      expect(dialect.literal(structuredClone(literal))).toBe(dialect.literal(literal));
    }
  });
});
