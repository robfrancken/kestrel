import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import {
  EXPLAIN_RAW_MAX_BYTES,
  ExplainPlanSchema,
  type CellValue,
  type ExplainNode,
  type ObjectRef,
  type SchemaNode,
} from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import {
  aliasTables,
  normalizeSqlite,
  planRows,
  relationLookup,
  type PlanRow,
} from '../src/explain/normalize';
import { EXPLAIN_QUERIES, nodes } from './explain/support';

// The SQLite plan normaliser (WP 5.9 plan, Task D3): EXPLAIN QUERY PLAN rows into ExplainPlan. explain/raw/ holds
// the rows SQLite gave for the fixture queries, captured from the driver's own engine (see its README);
// explain/golden/ the normalised plans.

const RAW = path.join(import.meta.dirname, 'explain', 'raw');
const read = (name: string): CellValue[][] =>
  JSON.parse(readFileSync(path.join(RAW, name), 'utf8')) as CellValue[][];

const ref = (name: string, kind: 'table' | 'view' = 'table'): ObjectRef => ({
  connectionId: '',
  database: null,
  schema: null,
  name,
  kind,
});

/** The conformance fixture's tables and view, as the introspector lists them. */
const FIXTURE: SchemaNode[] = [
  ...['suite_customers', 'suite_orders', 'suite_types', 'suite_nokey', 'suite_big', 'Weird "Name" Tbl'].map(
    (name) => ({ ref: ref(name) }),
  ),
  { ref: ref('suite_view', 'view') },
];

const row = (id: number, parent: number, detail: string): PlanRow => ({ id, parent, detail });
const plan = (...rows: PlanRow[]) => normalizeSqlite(rows, relationLookup(FIXTURE));
/** The one node `rows` plan, below the root. */
const only = (detail: string): ExplainNode => plan(row(2, 0, detail)).root.children[0]!;

/** SQLite 3.53's rows for the `compound` fixture query. */
const COMPOUND = [
  row(2, 0, 'MERGE (EXCEPT)'),
  row(4, 2, 'LEFT'),
  row(6, 4, 'MERGE (UNION)'),
  row(8, 6, 'LEFT'),
  row(11, 8, 'SCAN suite_customers'),
  row(18, 6, 'RIGHT'),
  row(21, 18, 'SCAN suite_orders USING COVERING INDEX suite_orders_customer_placed'),
  row(61, 2, 'RIGHT'),
  row(64, 61, 'SEARCH suite_big USING INTEGER PRIMARY KEY (rowid>?)'),
];

describe('normalizeSqlite', () => {
  const captures = readdirSync(RAW).filter((name) => name.endsWith('.txt'));

  it('has a capture of every fixture query', () => {
    for (const query of Object.keys(EXPLAIN_QUERIES))
      expect(
        captures.some((name) => name.endsWith(`-${query}.txt`)),
        query,
      ).toBe(true);
  });

  it.each(captures)('normalises %s as its golden file says', async (name) => {
    const normalized = normalizeSqlite(planRows(read(name)), relationLookup(FIXTURE));
    expect(ExplainPlanSchema.safeParse(normalized).success).toBe(true);
    await expect(`${JSON.stringify(normalized, null, 2)}\n`).toMatchFileSnapshot(
      `explain/golden/${name.replace(/\.txt$/, '.plan.golden')}`,
    );
  });

  it('a compound query nests its parts', () => {
    const { root } = plan(...COMPOUND);
    expect(root).toMatchObject({ id: 'n1', type: 'QUERY PLAN', relation: null, detail: null });
    const [merge] = root.children;
    expect(merge).toMatchObject({ type: 'MERGE', detail: '(EXCEPT)' });
    expect(merge!.children.map((node) => node.type)).toEqual(['LEFT', 'RIGHT']);
    const union = merge!.children[0]!.children[0]!;
    expect(union).toMatchObject({ type: 'MERGE', detail: '(UNION)' });
    expect(union.children.map((side) => side.children.map((node) => node.relation?.name))).toEqual([
      ['suite_customers'],
      ['suite_orders'],
    ]);
    expect(merge!.children[1]!.children[0]).toMatchObject({ type: 'SEARCH', relation: ref('suite_big') });
  });

  it('numbers the nodes in pre-order from n1, the root', () => {
    const { root } = plan(...COMPOUND);
    expect(nodes(root).map((node) => node.id)).toEqual(
      Array.from({ length: COMPOUND.length + 1 }, (_, i) => `n${i + 1}`),
    );
    expect(nodes(root).map((node) => node.detail ?? node.type)).toEqual([
      'QUERY PLAN',
      '(EXCEPT)',
      'LEFT',
      '(UNION)',
      'LEFT',
      'suite_customers',
      'RIGHT',
      'suite_orders USING COVERING INDEX suite_orders_customer_placed',
      'RIGHT',
      'suite_big USING INTEGER PRIMARY KEY (rowid>?)',
    ]);
  });

  it('draws raw as the sqlite3 shell does', () => {
    expect(plan(...COMPOUND).raw).toEqual({
      format: 'text',
      text: [
        'QUERY PLAN',
        '`--MERGE (EXCEPT)',
        '   |--LEFT',
        '   |  `--MERGE (UNION)',
        '   |     |--LEFT',
        '   |     |  `--SCAN suite_customers',
        '   |     `--RIGHT',
        '   |        `--SCAN suite_orders USING COVERING INDEX suite_orders_customer_placed',
        '   `--RIGHT',
        '      `--SEARCH suite_big USING INTEGER PRIMARY KEY (rowid>?)',
      ].join('\n'),
    });
  });

  it('a SCAN of a table without an index is a full scan of it', () => {
    expect(only('SCAN suite_big')).toMatchObject({
      type: 'SCAN',
      detail: 'suite_big',
      relation: ref('suite_big'),
      fullScan: true,
    });
  });

  it('covering index scan is not a full scan', () => {
    expect(only('SCAN suite_orders USING COVERING INDEX suite_orders_customer_placed')).toMatchObject({
      relation: ref('suite_orders'),
      fullScan: false,
    });
    expect(only('SCAN suite_orders USING INDEX suite_orders_customer_placed').fullScan).toBe(false);
    expect(only('SEARCH suite_customers USING INTEGER PRIMARY KEY (rowid=?)')).toMatchObject({
      type: 'SEARCH',
      relation: ref('suite_customers'),
      fullScan: false,
    });
  });

  it.each([
    ['SCAN U', 'SCAN', 'U'],
    [
      'SEARCH SUITE_BIG USING INTEGER PRIMARY KEY (rowid=?)',
      'SEARCH',
      'SUITE_BIG USING INTEGER PRIMARY KEY (rowid=?)',
    ],
    ['USE TEMP B-TREE FOR GROUP BY', 'USE TEMP B-TREE', 'FOR GROUP BY'],
    ['CORRELATED SCALAR SUBQUERY 1', 'CORRELATED SCALAR SUBQUERY', '1'],
    ['LIST SUBQUERY 2', 'LIST SUBQUERY', '2'],
    ['MERGE (UNION ALL)', 'MERGE', '(UNION ALL)'],
    ['MATERIALIZE T', 'MATERIALIZE', 'T'],
    ['CO-ROUTINE sub', 'CO-ROUTINE', 'sub'],
    ['BLOOM FILTER ON o (customer_id=?)', 'BLOOM FILTER ON', 'o (customer_id=?)'],
    ['COMPOUND QUERY', 'COMPOUND QUERY', null],
    ['MULTI-INDEX OR', 'MULTI-INDEX OR', null],
    ['(something new)', '(something new)', null],
  ])('%s is a %s node', (line, type, detail) => {
    expect(only(line)).toMatchObject({ type, detail });
  });

  it('finds relations as SQLite finds names: ASCII case-insensitive, `main.` optional', () => {
    expect(only('SCAN SUITE_BIG').relation).toEqual(ref('suite_big'));
    expect(only('SCAN main.suite_big').relation).toEqual(ref('suite_big'));
    expect(only('SCAN Weird "Name" Tbl USING COVERING INDEX x').relation).toEqual(ref('Weird "Name" Tbl'));
    expect(only('SCAN suite_view').relation).toEqual(ref('suite_view', 'view'));
    expect(only('SCAN temp.suite_big').relation).toBeNull();
    const cafe = relationLookup([{ ref: ref('café') }]);
    expect(cafe('CAFé')).toEqual(ref('café'));
    // SQLite folds ASCII letters only, so É is not é.
    expect(cafe('CAFÉ')).toBeNull();
  });

  it('an alias the statement gave finds the table behind it', () => {
    const lookup = relationLookup(
      FIXTURE,
      aliasTables(
        'SELECT c.name FROM suite_customers C JOIN main.suite_orders AS o ON o.customer_id = c.id ' +
          'WHERE c.id IN (SELECT v.id FROM suite_view v)',
      ),
    );
    const lineOf = (detail: string): ExplainNode =>
      normalizeSqlite([row(2, 0, detail)], lookup).root.children[0]!;
    expect(lineOf('SCAN o USING COVERING INDEX suite_orders_customer_placed').relation).toEqual(
      ref('suite_orders'),
    );
    // SQLite folds ASCII letters when it compares names, aliases included.
    expect(lineOf('SEARCH c USING INTEGER PRIMARY KEY (rowid=?)').relation).toEqual(ref('suite_customers'));
    expect(lineOf('SCAN v').relation).toEqual(ref('suite_view', 'view'));
    // A name the statement didn't alias is looked up as it is.
    expect(lineOf('SCAN suite_big').relation).toEqual(ref('suite_big'));
  });

  it('an alias that stands for two tables, or for a CTE, finds none', () => {
    const lookup = relationLookup(
      FIXTURE,
      aliasTables(
        'WITH t AS (SELECT 1) SELECT * FROM t AS t2, suite_orders x WHERE EXISTS (SELECT 1 FROM suite_big x)',
      ),
    );
    expect(lookup('x')).toBeNull();
    expect(lookup('t2')).toBeNull();
    expect(lookup('suite_orders')).toEqual(ref('suite_orders'));
  });

  it('an alias, a CTE or a source SQLite names itself has no relation', () => {
    expect(only('SCAN o USING COVERING INDEX suite_orders_customer_placed').relation).toBeNull();
    expect(only('SCAN t').relation).toBeNull();
    for (const line of [
      'SCAN CONSTANT ROW',
      'SCAN 3 CONSTANT ROWS',
      'SCAN 2-ROW VALUES CLAUSE',
      'SCAN (subquery-1)',
    ])
      expect(only(line), line).toMatchObject({ relation: null, fullScan: false });
  });

  it('counts and costs are null: EXPLAIN QUERY PLAN has none', () => {
    for (const node of nodes(plan(...COMPOUND).root))
      expect(node).toMatchObject({
        estimatedRows: null,
        actualRows: null,
        loops: null,
        startupCost: null,
        totalCost: null,
        actualTimeMs: null,
        buffers: null,
        spilled: null,
        extra: {},
      });
    expect(plan(...COMPOUND)).toMatchObject({
      engine: 'sqlite',
      analyzed: false,
      planningMs: null,
      executionMs: null,
      highlights: [],
      truncated: false,
    });
  });

  it('a __proto__ key in the plan stays data', () => {
    expect(only('SCAN __proto__').relation).toBeNull();
    const lookup = relationLookup([{ ref: ref('__proto__') }]);
    const node = normalizeSqlite([row(2, 0, 'SCAN __proto__')], lookup).root.children[0]!;
    expect(node.relation).toEqual(ref('__proto__'));
    expect(Object.getPrototypeOf(node.extra)).toBe(Object.prototype);
  });

  it('a row whose parent is unknown, or comes later, hangs under the root', () => {
    const { root } = plan(
      row(2, 0, 'SCAN a'),
      row(5, 99, 'SCAN b'),
      row(7, 9, 'SCAN c'),
      row(9, 2, 'SCAN d'),
    );
    expect(root.children.map((node) => node.detail)).toEqual(['a', 'b', 'c']);
    expect(root.children[0]!.children.map((node) => node.detail)).toEqual(['d']);
  });

  it('an empty plan is the root alone', () => {
    expect(plan()).toMatchObject({ root: { type: 'QUERY PLAN', children: [] }, raw: { text: 'QUERY PLAN' } });
  });

  it('walks a 20,000-deep plan without recursion, and stops drawing raw past EXPLAIN_RAW_MAX_BYTES', () => {
    const rows = Array.from({ length: 20_000 }, (_, i) => row(i + 1, i, `SCAN t${i}`));
    const { root, raw } = plan(...rows);
    let depth = 0;
    for (let node: ExplainNode | undefined = root; node; node = node.children[0]) depth++;
    expect(depth).toBe(20_001);
    // Past the limit, so the core still cuts it and marks the plan truncated.
    expect(raw.text.length).toBeGreaterThan(EXPLAIN_RAW_MAX_BYTES);
    expect(raw.text.length).toBeLessThan(EXPLAIN_RAW_MAX_BYTES + 64 * 1024);
  });
});

describe('planRows', () => {
  it('reads id, parent and detail, and leaves notused out', () => {
    expect(planRows([[2, 0, 216, 'SCAN suite_big']])).toEqual([
      { id: 2, parent: 0, detail: 'SCAN suite_big' },
    ]);
  });

  it.each([
    ['an id that is not an integer', [['2', 0, 0, 'SCAN secret']]],
    ['a fractional parent', [[2, 0.5, 0, 'SCAN secret']]],
    ['a missing detail', [[2, 0, 0]]],
    ['a detail that is not text', [[2, 0, 0, { $t: 'json', v: 'secret' }]]],
  ])('refuses %s, without quoting it', (_, cells) => {
    let thrown: unknown;
    try {
      planRows(cells as CellValue[][]);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toMatchObject({ code: 'INTERNAL' });
    expect(String((thrown as Error).message)).not.toContain('secret');
  });
});
