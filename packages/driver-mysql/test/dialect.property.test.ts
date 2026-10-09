import type {
  CellValue,
  ColumnDefinition,
  FilterCondition,
  FilterGroup,
  FilterOperator,
  ObjectRef,
  RowChange,
  TableChange,
  TableStructure,
} from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { createMysqlDialect, type MysqlDialectOptions } from '../src/dialect';

// Spec 02 §7.5: the same input gives byte-identical SQL. A seeded generator (mulberry32) builds random filters,
// row changes and structure changes; each is rendered by two separately created dialects, from the input and from
// a deep copy of it, and must come out the same every time.

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SEED = 20261007;
const ROUNDS = 300;
const NAMES = ['id', 'name', 'na`me', 'Weird "x"', 'é', 'score'];
const STRINGS = ["it's", 'C:\\p\\', '50%_off', '🦄', '', 'a\nb', "\\' OR 1=1 --"];
const OPERATORS: FilterOperator[] = [
  'eq',
  'neq',
  'lt',
  'lte',
  'gt',
  'gte',
  'contains',
  'notContains',
  'startsWith',
  'endsWith',
  'isNull',
  'isNotNull',
  'isEmpty',
  'isNotEmpty',
  'in',
  'notIn',
  'between',
  'isTrue',
  'isFalse',
];

function generator(random: () => number) {
  const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)] as T;
  const value = (): CellValue =>
    pick<() => CellValue>([
      () => null,
      () => pick(STRINGS),
      () => Math.round(random() * 1e6) / 100,
      () => random() < 0.5,
      () => ({ $t: 'bigint', v: '18446744073709551615' }),
      () => ({ $t: 'decimal', v: '-12.3400' }),
      () => ({ $t: 'date', v: '0000-00-00' }),
      () => ({ $t: 'json', v: '{"a":[1,"x\'y"]}' }),
      () => ({ $t: 'bytes', base64: Buffer.from(pick(STRINGS)).toString('base64') }),
    ])();
  const condition = (): FilterCondition => {
    const operator = pick(OPERATORS);
    const list = operator === 'in' || operator === 'notIn' || operator === 'between';
    const text = ['contains', 'notContains', 'startsWith', 'endsWith'].includes(operator);
    return {
      type: 'condition',
      id: String(random()),
      enabled: random() < 0.9,
      column: pick(NAMES),
      operator,
      value: list
        ? operator === 'between'
          ? [value(), value()]
          : [value(), value(), value()]
        : text
          ? pick(STRINGS)
          : value(),
    };
  };
  const group = (depth: number): FilterGroup => ({
    type: 'group',
    id: String(random()),
    enabled: random() < 0.95,
    op: random() < 0.5 ? 'and' : 'or',
    items: Array.from({ length: Math.floor(random() * 4) }, () =>
      depth < 2 && random() < 0.3 ? group(depth + 1) : condition(),
    ),
  });
  const record = (): Record<string, CellValue> =>
    Object.fromEntries(Array.from({ length: 1 + Math.floor(random() * 3) }, () => [pick(NAMES), value()]));
  const rowChange = (): RowChange =>
    pick<() => RowChange>([
      () => ({ op: 'insert', values: record() }),
      () => ({ op: 'update', key: { id: value() }, set: record() }),
      () => ({ op: 'delete', key: record() }),
    ])();
  const column = (): ColumnDefinition => ({
    name: pick(NAMES),
    dataType: pick(['int', 'varchar(100)', 'decimal(10,2)', 'json', 'datetime(6)']),
    nullable: random() < 0.5,
    default: pick<ColumnDefinition['default']>([
      { kind: 'none' },
      { kind: 'null' },
      { kind: 'literal', value: pick(STRINGS) },
      { kind: 'expression', sql: 'CURRENT_TIMESTAMP' },
    ]),
    autoIncrement: false,
    comment: random() < 0.3 ? pick(STRINGS) : null,
    collation: null,
  });
  const tableChange = (): TableChange =>
    pick<() => TableChange>([
      () => ({ kind: 'addColumn', column: column(), after: pick([undefined, null, pick(NAMES)]) }),
      () => ({ kind: 'alterColumn', name: pick(NAMES), column: column() }),
      () => ({ kind: 'dropColumn', name: pick(NAMES) }),
      () => ({ kind: 'renameColumn', name: pick(NAMES), newName: pick(NAMES) }),
      () => ({
        kind: 'addIndex',
        index: { name: pick([null, 'ix']), columns: [{ name: pick(NAMES) }], unique: random() < 0.5 },
      }),
      () => ({ kind: 'dropCheck', name: pick(NAMES) }),
      () => ({ kind: 'setComment', comment: pick([null, ...STRINGS]) }),
    ])();
  return { group, rowChange, tableChange };
}

const ref: ObjectRef = { connectionId: '', database: 'd`b', schema: null, name: 't', kind: 'table' };
const structure: TableStructure = {
  ref,
  columns: NAMES.map((name, i) => ({
    name,
    ordinal: i + 1,
    dataType: 'varchar(10)',
    baseType: 'varchar',
    length: 10,
    precision: null,
    scale: null,
    nullable: true,
    default: null,
    autoIncrement: false,
    identity: null,
    generated: null,
    comment: null,
    collation: null,
    enumValues: null,
    isPrimaryKey: name === 'id',
    foreignKey: null,
  })),
  primaryKey: ['id'],
  indexes: [],
  foreignKeys: [],
  referencedBy: [],
  checks: [],
  uniques: [],
  triggers: [],
  comment: null,
  info: {},
  definition: null,
};

const FLAVORS: MysqlDialectOptions[] = [
  { flavor: 'mysql', version: 80043, noBackslashEscapes: false },
  { flavor: 'mysql', version: 50744, noBackslashEscapes: true },
  { flavor: 'mariadb', version: 110803, noBackslashEscapes: false },
  { flavor: 'mariadb', version: 100434, noBackslashEscapes: true },
];

/** Renders `fn` with two fresh dialects, once on the input and once on a deep copy. */
function renders<T>(
  options: MysqlDialectOptions,
  input: T,
  fn: (d: ReturnType<typeof createMysqlDialect>, x: T) => unknown,
) {
  const results = [createMysqlDialect(options), createMysqlDialect(options)].flatMap((d) => [
    fn(d, input),
    fn(d, structuredClone(input)),
  ]);
  return results;
}

describe.each(FLAVORS)(
  'deterministic SQL: $flavor $version, NO_BACKSLASH_ESCAPES $noBackslashEscapes',
  (options) => {
    it(`gives byte-identical select and count SQL for ${ROUNDS} random filters`, () => {
      const gen = generator(mulberry32(SEED));
      for (let i = 0; i < ROUNDS; i++) {
        const filters = gen.group(0);
        const select = renders(options, filters, (d, f) =>
          d.select({
            ref,
            columns: null,
            filters: f,
            sort: [{ column: 'id', direction: 'asc' }],
            limit: 10,
            offset: 5,
          }),
        );
        expect(new Set(select).size).toBe(1);
        expect(new Set(renders(options, filters, (d, f) => d.count({ ref, filters: f }))).size).toBe(1);
      }
    });

    it(`gives byte-identical row-change SQL for ${ROUNDS} random edits`, () => {
      const gen = generator(mulberry32(SEED + 1));
      for (let i = 0; i < ROUNDS; i++) {
        const changes = Array.from({ length: 3 }, () => gen.rowChange());
        const sql = renders(options, changes, (d, c) =>
          JSON.stringify(d.rowChanges({ ref, structure, keyColumns: ['id'], changes: c, returning: true })),
        );
        expect(new Set(sql).size).toBe(1);
      }
    });

    it(`gives byte-identical ALTER TABLE SQL for ${ROUNDS} random structure changes`, () => {
      const gen = generator(mulberry32(SEED + 2));
      for (let i = 0; i < ROUNDS; i++) {
        const changes = Array.from({ length: 4 }, () => gen.tableChange());
        const sql = renders(options, changes, (d, c) =>
          JSON.stringify(d.structure({ kind: 'alterTable', ref, changes: c }, structure)),
        );
        expect(new Set(sql).size).toBe(1);
        expect(JSON.parse(sql[0] as string)).toMatchObject({ transactional: false });
      }
    });
  },
);
