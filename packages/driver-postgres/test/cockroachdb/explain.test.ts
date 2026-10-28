import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { ExplainPlanSchema, type CellValue, type ExplainNode } from '@suite/contracts';
import type { DriverSession, ExecuteOptions } from '@suite/driver-api';
import { describe, expect, it } from 'vitest';

import { explainCockroach, normalizeCockroach } from '#driver-postgres/profiles/cockroachdb/explain';

// CockroachDB's plans (WP 5.6 plan §2.2, Task 4.3): EXPLAIN (VERBOSE) answers a text tree, one `info` row per line,
// which the driver parses. explain/raw/ holds the server's text (see its README); explain/golden/ the parsed plans.

const RAW = path.join(import.meta.dirname, 'explain', 'raw');
const read = (name: string): string => readFileSync(path.join(RAW, name), 'utf8');

/** Every node, in pre-order. */
function nodes(root: ExplainNode): ExplainNode[] {
  const found: ExplainNode[] = [];
  const stack = [root];
  for (let node = stack.pop(); node; node = stack.pop()) {
    found.push(node);
    stack.push(...[...node.children].reverse());
  }
  return found;
}

describe('normalizeCockroach', () => {
  const captures = readdirSync(RAW).filter((name) => name.endsWith('.txt'));

  it.each(captures)('parses %s as its golden file', async (name) => {
    const text = read(name);
    const plan = normalizeCockroach(text, name.endsWith('-analyze.txt'));
    expect(ExplainPlanSchema.parse(plan)).toEqual(plan);
    expect(plan.raw).toEqual({ format: 'text', text });
    const { raw: _raw, ...rest } = plan;
    void _raw;
    await expect(`${JSON.stringify(rest, null, 2)}\n`).toMatchFileSnapshot(
      `explain/golden/${name.replace(/\.txt$/, '.plan.golden')}`,
    );
  });

  it('reads CockroachDB’s own VERBOSE example: sort, index join, scan', () => {
    const plan = normalizeCockroach(read('testdata-sort.txt'), false);
    expect(plan).toMatchObject({
      engine: 'cockroachdb',
      analyzed: false,
      planningMs: null,
      executionMs: null,
    });
    const [sort, join, scan] = nodes(plan.root);
    expect(nodes(plan.root).map((node) => [node.id, node.type])).toEqual([
      ['n1', 'sort'],
      ['n2', 'index join'],
      ['n3', 'scan'],
    ]);
    expect(sort).toMatchObject({ estimatedRows: 10, relation: null, detail: '+b', fullScan: false });
    expect(sort?.extra).toEqual({ columns: '(a, b)', order: '+b' });
    expect(join).toMatchObject({ relation: { name: 'tc', schema: null, kind: 'table' } });
    expect(join?.extra).toMatchObject({ 'key columns': 'rowid', parallel: true });
    expect(scan).toMatchObject({ estimatedRows: 10, detail: '/10-/11', fullScan: false, children: [] });
    expect(scan?.relation?.name).toBe('tc');
    for (const node of nodes(plan.root))
      expect(node).toMatchObject({ actualRows: null, actualTimeMs: null, loops: null, buffers: null });
  });

  it('reads ANALYZE’s times, actual rows and full scans', () => {
    const plan = normalizeCockroach(read('docs-group-analyze.txt'), true);
    expect(plan).toMatchObject({ analyzed: true, planningMs: 4, executionMs: 5 });
    const [group, scan] = nodes(plan.root);
    expect(group).toMatchObject({
      type: 'group (streaming)',
      actualRows: 9,
      estimatedRows: 9,
      detail: 'city',
    });
    expect(scan).toMatchObject({
      type: 'scan',
      relation: { name: 'rides' },
      estimatedRows: 500,
      actualRows: 500,
      fullScan: true,
      detail: 'FULL SCAN',
    });
    expect(scan?.extra).toMatchObject({ 'KV time': '4ms', 'sql cpu time': '205µs' });
  });

  it('reads thousands separators, and execution times in µs, ms and s', () => {
    const text = [
      'planning time: 250µs',
      'execution time: 1.5s',
      '',
      '• scan',
      '  actual row count: 12,385',
      '  execution time: 1.2ms',
      '  estimated row count: 125,000 (100% of the table; stats collected 19 minutes ago)',
      '  table: rides@rides_pkey',
      '  spans: FULL SCAN (SOFT LIMIT)',
    ].join('\n');
    const plan = normalizeCockroach(text, true);
    expect(plan).toMatchObject({ planningMs: 0.25, executionMs: 1500 });
    expect(plan.root).toMatchObject({
      estimatedRows: 125_000,
      actualRows: 12_385,
      actualTimeMs: 1.2,
      fullScan: true,
    });
  });

  it('keeps a __proto__ property as data', () => {
    const plan = normalizeCockroach(['• scan', '  __proto__: x', '  table: t@t_pkey'].join('\n'), false);
    expect(Object.getPrototypeOf(plan.root.extra)).toBe(Object.prototype);
    expect(Object.hasOwn(plan.root.extra, '__proto__')).toBe(true);
  });

  it('refuses text without a plan, without quoting it', () => {
    for (const text of ['', 'distribution: local\nvectorized: true', 'no plan here'])
      expect(() => normalizeCockroach(text, false)).toThrow(expect.objectContaining({ code: 'INTERNAL' }));
    let caught: unknown;
    try {
      normalizeCockroach('secret value', false);
    } catch (error) {
      caught = error;
    }
    expect((caught as Error).message).not.toContain('secret');
  });
});

describe('explainCockroach', () => {
  /** A session that answers every statement with the rows of `text`, one line each, and records what it ran. */
  function fakeSession(text: string) {
    const sent: string[] = [];
    const session = {
      execute: async (sql: string, opts: ExecuteOptions) => {
        sent.push(sql);
        await opts.onRows(text.split('\n').map((line): CellValue[] => [line]));
        return { kind: 'rows' };
      },
    } as unknown as DriverSession;
    return { session, sent };
  }
  const signal = () => new AbortController().signal;
  const plan = (sql: string, analyze: boolean, text = read('testdata-sort.txt')) => {
    const { session, sent } = fakeSession(text);
    return { sent, result: explainCockroach(session, sql, { analyze, signal: signal() }) };
  };

  it('sends EXPLAIN (VERBOSE), or EXPLAIN ANALYZE (VERBOSE), and parses the rows', async () => {
    const plain = plan('SELECT * FROM tc WHERE a = 10 ORDER BY b', false);
    expect((await plain.result).root.type).toBe('sort');
    expect(plain.sent).toEqual(['EXPLAIN (VERBOSE) SELECT * FROM tc WHERE a = 10 ORDER BY b']);

    const analysed = plan('UPDATE t SET a = 1 WHERE id = 1', true, read('docs-group-analyze.txt'));
    expect((await analysed.result).analyzed).toBe(true);
    expect(analysed.sent).toEqual(['EXPLAIN ANALYZE (VERBOSE) UPDATE t SET a = 1 WHERE id = 1']);
  });

  it('refuses ANALYZE of a schema change or an unknown statement before sending anything', async () => {
    for (const sql of ['CREATE INDEX i ON t (a)', 'ALTER TABLE t ADD COLUMN b INT', "BACKUP INTO 's3://b'"]) {
      const { sent, result } = plan(sql, true);
      await expect(result, sql).rejects.toMatchObject({
        code: 'UNSUPPORTED',
        message: 'CockroachDB commits schema changes at once, so they can’t be analysed and rolled back.',
      });
      expect(sent, sql).toEqual([]);
    }
  });

  it('plans a schema change without ANALYZE', async () => {
    const { sent, result } = plan('CREATE INDEX i ON t (a)', false);
    await expect(result).resolves.toMatchObject({ analyzed: false });
    expect(sent).toEqual(['EXPLAIN (VERBOSE) CREATE INDEX i ON t (a)']);
  });
});
