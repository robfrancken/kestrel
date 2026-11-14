import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { EXPLAIN_MAX_DEPTH, ExplainPlanSchema, type CellValue, type ExplainNode } from '@suite/contracts';
import type { DriverSession, ExecuteOptions } from '@suite/driver-api';
import { describe, expect, it } from 'vitest';

import { explainRedshift, normalizeRedshift } from '#driver-postgres/profiles/redshift/explain';

// Redshift's plans (WP 5.6 plan §2.3, Task 5.3): EXPLAIN answers indented text in one QUERY PLAN column (`XN … (cost=…
// rows=… width=…)` nodes with `->  ` children), without ANALYZE or JSON. explain/raw/ holds plans as the AWS docs print
// them (see its README); explain/golden/ the parsed plans.

const RAW = path.join(import.meta.dirname, 'explain', 'raw');
const read = (name: string): string => readFileSync(path.join(RAW, name), 'utf8');

function nodes(root: ExplainNode): ExplainNode[] {
  const found: ExplainNode[] = [];
  const stack = [root];
  for (let node = stack.pop(); node; node = stack.pop()) {
    found.push(node);
    stack.push(...[...node.children].reverse());
  }
  return found;
}

describe('normalizeRedshift', () => {
  const captures = readdirSync(RAW).filter((name) => name.endsWith('.txt'));

  it.each(captures)('parses %s as its golden file', async (name) => {
    const text = read(name);
    const plan = normalizeRedshift(text);
    expect(ExplainPlanSchema.parse(plan)).toEqual(plan);
    expect(plan.raw).toEqual({ format: 'text', text });
    const { raw: _raw, ...rest } = plan;
    void _raw;
    await expect(`${JSON.stringify(rest, null, 2)}\n`).toMatchFileSnapshot(
      `explain/golden/${name.replace(/\.txt$/, '.plan.golden')}`,
    );
  });

  it('reads the docs’ hash join: its distribution, costs, rows and children', () => {
    const plan = normalizeRedshift(read('docs-hash-join.txt'));
    expect(plan).toMatchObject({ engine: 'redshift', analyzed: false, planningMs: null, executionMs: null });
    expect(nodes(plan.root).map((node) => [node.id, node.type, node.relation?.name ?? null])).toEqual([
      ['n1', 'XN Hash Join DS_DIST_OUTER', null],
      ['n2', 'XN Seq Scan on event', 'event'],
      ['n3', 'XN Hash', null],
      ['n4', 'XN Seq Scan on venue', 'venue'],
    ]);
    expect(plan.root).toMatchObject({
      estimatedRows: 8712,
      startupCost: 2.52,
      totalCost: 58653620.93,
      detail: '("outer".venueid = "inner".venueid)',
      fullScan: false,
      actualRows: null,
    });
    expect(plan.root.extra).toMatchObject({ distribution: 'DS_DIST_OUTER', width: 43 });
    const [, event] = nodes(plan.root);
    expect(event).toMatchObject({ fullScan: true, estimatedRows: 8798, totalCost: 87.98 });
    expect(plan.root.children[1]?.children.map((node) => node.type)).toEqual(['XN Seq Scan on venue']);
  });

  it('reads a scan’s alias and filter', () => {
    const plan = normalizeRedshift(read('docs-rls-secure-scan.txt'));
    const scan = nodes(plan.root).find((node) => node.type.startsWith('XN Seq Scan'));
    expect(scan).toMatchObject({ relation: { name: 'dim_tbl' }, detail: '(("k" / 10) > 0)', fullScan: true });
    expect(scan?.extra).toMatchObject({ alias: 'd' });
  });

  it('makes no node deeper than the contract allows', () => {
    const lines = ['XN Limit  (cost=0.00..1.00 rows=1 width=4)'];
    for (let depth = 1; depth < EXPLAIN_MAX_DEPTH + 20; depth++)
      lines.push(`${' '.repeat(depth * 6 - 4)}->  XN Subquery Scan s  (cost=0.00..1.00 rows=1 width=4)`);
    const plan = normalizeRedshift(lines.join('\n'));
    expect(ExplainPlanSchema.parse(plan)).toEqual(plan);
    expect(plan.truncated).toBe(true);
  });

  it('refuses text without a plan, without quoting it', () => {
    for (const text of ['', 'secret value'])
      expect(() => normalizeRedshift(text)).toThrow(expect.objectContaining({ code: 'INTERNAL' }));
  });

  // Review of #450, item 1: a node pattern that started with a lazy `.*?` before `\s+` backtracked over every run of
  // spaces, so a 40,000-space line took seconds. Long space runs in a Filter: line and in a node line read linearly.
  it('reads a 1 MB Filter: line and a 1 MB node line in time proportional to their length', () => {
    const cpuMs = (spaces: number): number => {
      const text = [
        'XN Seq Scan on t  (cost=0.00..1.00 rows=1 width=4)',
        `  Filter: (${' '.repeat(spaces)}x)`,
        `  ->  XN Seq Scan on u${' '.repeat(spaces)}y  (cost=0.00..1.00 rows=1 width=4)`,
      ].join('\n');
      const started = process.cpuUsage();
      normalizeRedshift(text);
      const cpu = process.cpuUsage(started);
      return (cpu.user + cpu.system) / 1000;
    };
    cpuMs(1024); // warm up
    const small = cpuMs(64 * 1024);
    expect(small).toBeLessThan(1000);
    const large = cpuMs(1024 * 1024);
    expect(large).toBeLessThan(Math.max(small, 5) * 40);
    expect(large).toBeLessThan(2000);
  });
});

describe('explainRedshift', () => {
  it('sends EXPLAIN and parses the QUERY PLAN rows; ANALYZE is refused, since Redshift has none', async () => {
    const sent: string[] = [];
    const session = {
      execute: async (sql: string, opts: ExecuteOptions) => {
        sent.push(sql);
        await opts.onRows(
          read('docs-seq-scan.txt')
            .split('\n')
            .map((line): CellValue[] => [line]),
        );
        return { kind: 'rows' };
      },
    } as unknown as DriverSession;
    const signal = new AbortController().signal;
    expect(
      (await explainRedshift(session, 'SELECT * FROM venue', { analyze: false, signal })).root.type,
    ).toBe('XN Seq Scan on venue');
    expect(sent).toEqual(['EXPLAIN SELECT * FROM venue']);
    await expect(explainRedshift(session, 'SELECT 1', { analyze: true, signal })).rejects.toMatchObject({
      code: 'UNSUPPORTED',
    });
    expect(sent).toHaveLength(1);
  });
});
