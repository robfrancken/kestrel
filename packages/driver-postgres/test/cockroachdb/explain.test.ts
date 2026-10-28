import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import {
  EXPLAIN_MAX_DEPTH,
  EXPLAIN_MAX_NODES,
  EXPLAIN_RAW_MAX_BYTES,
  ExplainPlanSchema,
  type CellValue,
  type ExplainNode,
} from '@suite/contracts';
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

  describe('bounded (review of #445)', () => {
    const scan = (indent: number) => `${' '.repeat(indent)}└── • scan`;

    it('makes no node deeper than the contract allows, and says the plan was cut', () => {
      const lines = Array.from({ length: EXPLAIN_MAX_DEPTH + 20 }, (_, depth) => scan(depth * 4));
      const plan = normalizeCockroach(lines.join('\n'), false);
      expect(ExplainPlanSchema.parse(plan)).toEqual(plan);
      expect(plan.truncated).toBe(true);
      let depth = 0;
      for (let node: ExplainNode | undefined = plan.root; node; node = node.children[0]) depth++;
      expect(depth).toBe(EXPLAIN_MAX_DEPTH);
    });

    it('makes no more nodes than the contract allows', () => {
      const lines = ['• union', ...Array.from({ length: EXPLAIN_MAX_NODES + 50 }, () => '├── • scan')];
      const plan = normalizeCockroach(lines.join('\n'), false);
      expect(nodes(plan.root)).toHaveLength(EXPLAIN_MAX_NODES);
      expect(plan.truncated).toBe(true);
    });

    it('keeps at most EXPLAIN_RAW_MAX_BYTES of text, cut at a line', () => {
      const line = '      estimated row count: 10 (missing stats)';
      const text = [
        '• scan',
        ...Array.from({ length: EXPLAIN_RAW_MAX_BYTES / line.length + 10 }, () => line),
      ].join('\n');
      const plan = normalizeCockroach(text, false);
      expect(new TextEncoder().encode(plan.raw.text).length).toBeLessThanOrEqual(EXPLAIN_RAW_MAX_BYTES);
      expect(plan.raw.text.endsWith(line)).toBe(true);
      expect(plan.truncated).toBe(true);
    });

    it('is not truncated when it fits', () => {
      expect(normalizeCockroach(read('testdata-sort.txt'), false).truncated).toBe(false);
    });

    it('reads 3,000 nested lines and then a million short ones in time proportional to their length', () => {
      const cpuMs = (text: string): number => {
        const started = process.cpuUsage();
        normalizeCockroach(text, true);
        const cpu = process.cpuUsage(started);
        return (cpu.user + cpu.system) / 1000;
      };
      const nested = Array.from({ length: 3000 }, (_, depth) => scan(depth * 4)).join('\n');
      const hostile = (short: number) => `${nested}\n${'  a: b\n'.repeat(short)}`;
      cpuMs(hostile(10_000)); // warm up
      const small = cpuMs(hostile(250_000));
      const large = cpuMs(hostile(1_000_000));
      expect(large).toBeLessThan(Math.max(small, 5) * 12);
      expect(large).toBeLessThan(2000);
    });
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

  it('analyses only reads and writes, refusing anything else before sending it (review of #445)', async () => {
    for (const sql of [
      'CREATE INDEX i ON t (a)',
      'ALTER TABLE t ADD COLUMN b INT',
      "BACKUP INTO 's3://b'",
      'USE other_db',
      'SET application_name = x',
      'BEGIN',
      // A write to the classifier, but CockroachDB refreshes a view as a schema change, which commits at once.
      'REFRESH MATERIALIZED VIEW v',
      '/* first */ refresh materialized view v',
    ]) {
      const { sent, result } = plan(sql, true);
      await expect(result, sql).rejects.toMatchObject({
        code: 'UNSUPPORTED',
        message:
          'CockroachDB analyses only reads and writes: a schema change, a refresh or a setting takes effect at ' +
          'once, so it can’t be rolled back.',
      });
      expect(sent, sql).toEqual([]);
    }
    for (const sql of ['SELECT 1', 'DELETE FROM t WHERE id = 1', 'UPSERT INTO t VALUES (1)']) {
      const { sent, result } = plan(sql, true, read('docs-group-analyze.txt'));
      await expect(result, sql).resolves.toMatchObject({ analyzed: true });
      expect(sent, sql).toEqual([`EXPLAIN ANALYZE (VERBOSE) ${sql}`]);
    }
  });

  it('stops keeping rows past EXPLAIN_RAW_MAX_BYTES', async () => {
    const line = '      estimated row count: 10 (missing stats)';
    const rows = ['• scan', ...Array.from({ length: (2 * EXPLAIN_RAW_MAX_BYTES) / line.length }, () => line)];
    const { result } = plan('SELECT 1', false, rows.join('\n'));
    const explained = await result;
    expect(new TextEncoder().encode(explained.raw.text).length).toBeLessThanOrEqual(EXPLAIN_RAW_MAX_BYTES);
    expect(explained.truncated).toBe(true);
  });

  it('plans a schema change without ANALYZE', async () => {
    const { sent, result } = plan('CREATE INDEX i ON t (a)', false);
    await expect(result).resolves.toMatchObject({ analyzed: false });
    expect(sent).toEqual(['EXPLAIN (VERBOSE) CREATE INDEX i ON t (a)']);
  });
});
