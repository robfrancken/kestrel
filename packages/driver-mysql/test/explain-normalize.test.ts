import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { ExplainPlanSchema, type ExplainNode, type ExplainPlan } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { normalizeMariadbJson } from '../src/explain/mariadb-json';
import { normalizeMysqlJson } from '../src/explain/mysql-json';
import { normalizeMysqlTree } from '../src/explain/mysql-tree';
import { aliasTables } from '../src/explain/shared';

// The MySQL and MariaDB plan normalisers (WP 5.9 plan, Task D2): EXPLAIN FORMAT=JSON, MySQL's EXPLAIN ANALYZE tree
// and MariaDB's ANALYZE FORMAT=JSON into ExplainPlan. explain/raw/ holds the servers' text for the fixture queries
// (see its README); explain/golden/ the normalised plans.

const RAW = path.join(import.meta.dirname, 'explain', 'raw');
const read = (name: string): string => readFileSync(path.join(RAW, name), 'utf8');

const JOIN_SQL =
  'SELECT c.name, count(*) FROM suite_customers c JOIN suite_orders o ON o.customer_id = c.id ' +
  'GROUP BY c.name ORDER BY count(*) DESC';

/** The normaliser a capture's name calls for, with the fixture queries' aliases. */
function normalize(name: string): ExplainPlan {
  const analyzed = name.endsWith('-analyze.txt');
  const text = read(name);
  if (name.startsWith('mariadb'))
    return normalizeMariadbJson(text, analyzed, aliasTables(JOIN_SQL, 'mariadb'));
  const aliases = aliasTables(JOIN_SQL, 'mysql');
  return analyzed ? normalizeMysqlTree(text, aliases) : normalizeMysqlJson(text, aliases);
}

/** Every node, in pre-order. */
function nodes(root: ExplainNode): ExplainNode[] {
  const found: ExplainNode[] = [];
  const visit = (node: ExplainNode): void => {
    found.push(node);
    node.children.forEach(visit);
  };
  visit(root);
  return found;
}

const shape = (plan: ExplainPlan): [string, string][] => nodes(plan.root).map((n) => [n.id, n.type]);

describe('the captures', () => {
  const captures = readdirSync(RAW).filter((name) => name.endsWith('.txt'));

  it('cover every fixture query in each format', () => {
    for (const name of [
      'mysql80-point',
      'mysql80-scan',
      'mysql80-join',
      'mysql80-write',
      'mysql84-point-analyze',
      'mysql84-scan-analyze',
      'mysql84-join-analyze',
      'mariadb118-point',
      'mariadb118-point-analyze',
      'mariadb118-scan',
      'mariadb118-scan-analyze',
      'mariadb118-join',
      'mariadb118-join-analyze',
      'mariadb118-write',
    ])
      expect(captures, name).toContain(`${name}.txt`);
  });

  it.each(captures)('normalise %s as its golden file', async (name) => {
    const plan = normalize(name);
    expect(ExplainPlanSchema.parse(plan)).toEqual(plan);
    expect(plan.raw.text).toBe(read(name));
    expect(plan.highlights).toEqual([]);
    const { raw: _raw, ...rest } = plan;
    void _raw;
    await expect(`${JSON.stringify(rest, null, 2)}\n`).toMatchFileSnapshot(
      `explain/golden/${name.replace(/\.txt$/, '.plan.golden')}`,
    );
  });
});

describe('normalizeMysqlJson', () => {
  it('maps each step of a join, in pre-order, and resolves the aliases', () => {
    const plan = normalize('mysql80-join.txt');
    expect(shape(plan)).toEqual([
      ['n1', 'query_block'],
      ['n2', 'ordering_operation'],
      ['n3', 'grouping_operation'],
      ['n4', 'nested_loop'],
      ['n5', 'ALL'],
      ['n6', 'ref'],
    ]);
    const [block, , , , customers, orders] = nodes(plan.root);
    expect(block).toMatchObject({ totalCost: 1.05, relation: null, fullScan: false });
    expect(customers).toMatchObject({
      relation: { name: 'suite_customers', kind: 'table', schema: null, database: null },
      fullScan: true,
      estimatedRows: 2,
      totalCost: 0.45,
    });
    expect(orders).toMatchObject({ relation: { name: 'suite_orders' }, fullScan: false });
    expect(orders?.extra).toMatchObject({
      key: 'suite_orders_customer_placed',
      'cost_info.read_cost': '0.50',
    });
    expect(orders?.extra).not.toHaveProperty('used_columns');
  });

  it('estimates the rows a scan passes on from the share it filters', () => {
    const [, table] = nodes(normalize('mysql80-scan.txt').root);
    expect(table).toMatchObject({
      type: 'ALL',
      estimatedRows: 9976.2,
      detail: "(`suite_explain`.`suite_big`.`payload` = 'row 5')",
      fullScan: true,
    });
    expect(table?.extra['rows_examined_per_scan']).toBe(99762);
  });

  it('plans only: no actual numbers or timings', () => {
    const plan = normalize('mysql80-point.txt');
    expect(plan).toMatchObject({ engine: 'mysql', analyzed: false, planningMs: null, executionMs: null });
    expect(
      nodes(plan.root).every((n) => n.actualRows === null && n.loops === null && n.actualTimeMs === null),
    ).toBe(true);
  });

  it('keeps a step it has never seen as a node named by its key', () => {
    const { root } = normalizeMysqlJson(
      '{"query_block": {"select_id": 1, "brand_new_step": {"what": "x", "table": {"table_name": "t", "access_type": "ALL"}}}}',
    );
    expect(shape({ root } as ExplainPlan)).toEqual([
      ['n1', 'query_block'],
      ['n2', 'brand_new_step'],
      ['n3', 'ALL'],
    ]);
    expect(root.children[0]?.extra).toEqual({ what: 'x' });
  });

  it('makes each subquery of a list a step of its own', () => {
    const { root } = normalizeMysqlJson(
      JSON.stringify({
        query_block: {
          table: { table_name: 't', access_type: 'ALL' },
          attached_subqueries: [
            { dependent: true, cacheable: false, query_block: { select_id: 2 } },
            { dependent: false, cacheable: true, query_block: { select_id: 3 } },
          ],
        },
      }),
    );
    expect(
      root.children.map((c) => [c.type, c.extra['dependent'], c.children[0]?.extra['select_id']]),
    ).toEqual([
      ['ALL', undefined, undefined],
      ['attached_subqueries', true, 2],
      ['attached_subqueries', false, 3],
    ]);
  });

  it('reads a layout without query_block as one generic step', () => {
    const { root } = normalizeMysqlJson('{"query": "x", "operation": "Table scan"}');
    expect(root).toMatchObject({ type: 'plan', children: [] });
  });

  it('a __proto__ key in the plan stays data', () => {
    const { root } = normalizeMysqlJson(
      '{"query_block": {"__proto__": "polluted", "constructor": 1, "table": {"table_name": "t", "__proto__": {"polluted": true}}}}',
    );
    expect(Object.getPrototypeOf(root.extra)).toBe(Object.prototype);
    expect(Object.getOwnPropertyDescriptor(root.extra, '__proto__')?.value).toBe('polluted');
    expect(root.extra['constructor']).toBe(1);
    // An object value is a step, and a step named __proto__ is only a name.
    expect(root.children[0]?.children.map((c) => c.type)).toEqual(['__proto__']);
    expect(Object.getPrototypeOf(root.children[0]?.children[0]?.extra)).toBe(Object.prototype);
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
  });

  it('keeps hostile values out of the numbers', () => {
    const { root } = normalizeMysqlJson(
      JSON.stringify({
        query_block: {
          cost_info: { query_cost: '-1' },
          table: { table_name: 't', rows_examined_per_scan: 'lots', filtered: 'x' },
        },
      }),
    );
    expect(root.totalCost).toBeNull();
    expect(root.children[0]?.estimatedRows).toBeNull();
  });

  it('builds a deep plan without recursing', () => {
    // Built as text: JSON.stringify itself recurses.
    const levels = 20_000;
    const step =
      '{"select_id": 1, "table": {"table_name": "t", "materialized_from_subquery": {"query_block": ';
    const text = `{"query_block": ${step.repeat(levels)}{}${'}}}'.repeat(levels)}}`;
    let depth = 1;
    for (let node = normalizeMysqlJson(text).root; node.children[0]; node = node.children[0]) depth++;
    expect(depth).toBe(1 + levels * 3);
  });

  it('refuses output that is not a plan, without echoing it', () => {
    for (const text of ['not json {secret}', '[]', '"secret"', '3'])
      expect(() => normalizeMysqlJson(text), text).toThrow(
        expect.objectContaining({
          code: 'INTERNAL',
          message: expect.not.stringContaining('secret') as unknown as string,
        }),
      );
  });
});

describe('normalizeMysqlTree', () => {
  it('nests the lines by indentation, names each step and resolves the aliases', () => {
    const plan = normalize('mysql84-join-analyze.txt');
    expect(shape(plan)).toEqual([
      ['n1', 'Sort'],
      ['n2', 'Table scan'],
      ['n3', 'Aggregate using temporary table'],
      ['n4', 'Nested loop inner join'],
      ['n5', 'Table scan'],
      ['n6', 'Covering index lookup'],
    ]);
    const [sort, temporary, , join, customers, orders] = nodes(plan.root);
    expect(sort).toMatchObject({ detail: '`count(*)` DESC', estimatedRows: null, actualRows: 1, loops: 1 });
    expect(temporary).toMatchObject({ relation: null, fullScan: true });
    expect(join).toMatchObject({ totalCost: 1.05, startupCost: null, estimatedRows: 2 });
    expect(customers).toMatchObject({ relation: { name: 'suite_customers' }, detail: 'c', fullScan: true });
    expect(orders).toMatchObject({
      relation: { name: 'suite_orders' },
      detail: 'o using suite_orders_customer_placed (customer_id=c.id)',
      actualRows: 0.5,
      loops: 2,
      fullScan: false,
    });
    // MySQL reports the time per loop.
    expect(orders?.actualTimeMs).toBeCloseTo(0.01976);
    expect(plan).toMatchObject({ engine: 'mysql', analyzed: true, planningMs: null, executionMs: 0.11 });
    expect(plan.raw.format).toBe('text');
  });

  it('reads a cost range and times written with an exponent', () => {
    const { root } = normalize('mysql84-point-analyze.txt');
    expect(root).toMatchObject({
      type: 'Rows fetched before execution',
      startupCost: 0,
      totalCost: 0,
      estimatedRows: 1,
      actualRows: 1,
    });
    expect(root.actualTimeMs).toBeCloseTo(0.00014);
  });

  it('a tree line it doesn’t recognise keeps its text as type', () => {
    const { root } = normalizeMysqlTree('-> Something new\n    weird line without arrow (whatever=1)');
    expect(root).toMatchObject({ type: 'Something new', detail: null, actualRows: null, totalCost: null });
    expect(root.children[0]).toMatchObject({ type: 'weird line without arrow', detail: '(whatever=1)' });
  });

  it('never-executed steps have zero loops', () => {
    const { root } = normalizeMysqlTree(
      '-> Filter: (false)  (cost=0 rows=0) (actual time=0.01..0.01 rows=0 loops=1)\n' +
        '    -> Table scan on t  (cost=1 rows=10) (never executed)',
    );
    expect(root.children[0]).toMatchObject({ actualRows: 0, loops: 0, actualTimeMs: 0 });
  });

  it('keeps a second top-level line under the root', () => {
    const { root } = normalizeMysqlTree('-> A\n-> B\n    -> C');
    expect(root.children.map((c) => [c.type, c.children.map((g) => g.type)])).toEqual([['B', ['C']]]);
  });

  it('not executable by iterator executor answers UNSUPPORTED', () => {
    expect(() => normalizeMysqlTree('<not executable by iterator executor>\n')).toThrow(
      expect.objectContaining({ code: 'UNSUPPORTED' }),
    );
  });

  it('builds a deep plan without recursing', () => {
    const levels = 2_000;
    const text = Array.from({ length: levels }, (_, i) => `${' '.repeat(i * 4)}-> Limit: 1 row(s)`).join(
      '\n',
    );
    let depth = 1;
    for (let node = normalizeMysqlTree(text).root; node.children[0]; node = node.children[0]) depth++;
    expect(depth).toBe(levels);
  });

  it('refuses empty output', () => {
    expect(() => normalizeMysqlTree('  \n')).toThrow(expect.objectContaining({ code: 'INTERNAL' }));
  });
});

describe('normalizeMariadbJson', () => {
  it('maps a join through filesort and its temporary table', () => {
    const plan = normalize('mariadb118-join-analyze.txt');
    expect(shape(plan)).toEqual([
      ['n1', 'query_block'],
      ['n2', 'filesort'],
      ['n3', 'temporary_table'],
      ['n4', 'nested_loop'],
      ['n5', 'ALL'],
      ['n6', 'ref'],
    ]);
    const [, filesort, , , customers, orders] = nodes(plan.root);
    expect(filesort).toMatchObject({ detail: 'count(0) desc', loops: 1, actualTimeMs: 0.009848 });
    expect(customers).toMatchObject({ relation: { name: 'suite_customers' }, fullScan: true, actualRows: 2 });
    // A table's time is the table's and the rest.
    expect(orders?.actualTimeMs).toBeCloseTo(0.009439);
    expect(orders).toMatchObject({ estimatedRows: 1, actualRows: 0.5, loops: 2, totalCost: 0.010572 });
    expect(orders?.extra['r_engine_stats.pages_accessed']).toBe(2);
    expect(plan).toMatchObject({
      engine: 'mariadb',
      analyzed: true,
      planningMs: 0.180215,
      executionMs: 0.062917,
    });
  });

  it('plans only: no r_ numbers', () => {
    const plan = normalize('mariadb118-scan.txt');
    expect(plan).toMatchObject({ analyzed: false, planningMs: null, executionMs: null });
    expect(
      nodes(plan.root).every((n) => n.actualRows === null && n.loops === null && n.actualTimeMs === null),
    ).toBe(true);
  });

  it('leaves a const table’s missing numbers empty', () => {
    const [, , table] = nodes(normalize('mariadb118-point-analyze.txt').root);
    expect(table).toMatchObject({ type: 'const', actualRows: null, loops: 0, actualTimeMs: null });
  });

  it('a __proto__ key in the plan stays data', () => {
    const { root } = normalizeMariadbJson('{"query_block": {"__proto__": "polluted", "r_loops": 1}}', true);
    expect(Object.getPrototypeOf(root.extra)).toBe(Object.prototype);
    expect(Object.getOwnPropertyDescriptor(root.extra, '__proto__')?.value).toBe('polluted');
    expect(root.loops).toBe(1);
  });
});
