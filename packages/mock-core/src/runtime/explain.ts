import { suiteError, type ExplainNode, type ExplainPlan, type ObjectRef } from '@suite/contracts';

import type { MockEngine } from '../fixtures/engines';

// explain.plan and explain.running (WP 4.1 for WPs 5.9 and 5.10): a small plan per engine, shaped like the engine's
// own, over the table the statement names. The mock runs nothing: an ANALYZE plan only fills in the actual numbers.

const TABLE = /\b(?:from|into|update|join)\s+((?:"[^"]+"|`[^`]+`|\w+)(?:\.(?:"[^"]+"|`[^`]+`|\w+))?)/i;

/** The table a statement names, unquoted and without its schema; `orders` when it names none. */
function tableOf(sql: string): string {
  const name = TABLE.exec(sql)?.[1]?.split('.').at(-1) ?? 'orders';
  return name.replace(/^["`]|["`]$/g, '');
}

const ROOTS: Record<MockEngine, { write: string; read: string; scan: string }> = {
  postgres: { write: 'ModifyTable', read: 'Limit', scan: 'Seq Scan' },
  mysql: { write: 'Update', read: 'Limit', scan: 'Table scan' },
  mariadb: { write: 'Update', read: 'Limit', scan: 'ALL' },
  sqlite: { write: 'SCAN', read: 'SCAN', scan: 'SCAN' },
};

function node(
  id: string,
  type: string,
  rows: number,
  analyzed: boolean,
  children: ExplainNode[] = [],
): ExplainNode {
  return {
    id,
    type,
    relation: null,
    detail: null,
    estimatedRows: rows,
    // The estimate misses the inner scan by 40×, so the highlights have something to flag.
    actualRows: analyzed ? (children.length === 0 ? rows * 40 : rows) : null,
    loops: analyzed ? 1 : null,
    startupCost: 0,
    totalCost: rows * 1.25,
    actualTimeMs: analyzed ? rows / 10 : null,
    buffers: analyzed ? { hit: rows, read: 3, written: 0 } : null,
    spilled: analyzed ? false : null,
    fullScan: false,
    extra: {},
    children,
  };
}

export function mockPlan(engine: MockEngine, sql: string, analyzed: boolean): ExplainPlan {
  const write = /^\s*(insert|update|delete|merge|replace)\b/i.test(sql);
  const roots = ROOTS[engine];
  const relation: ObjectRef = {
    connectionId: '',
    database: null,
    schema: engine === 'postgres' ? 'public' : null,
    name: tableOf(sql),
    kind: 'table',
  };
  const scan = { ...node('n2', roots.scan, 25, analyzed), relation, fullScan: true };
  const root = node('n1', write ? roots.write : roots.read, 25, analyzed, [scan]);
  return {
    engine,
    analyzed,
    root,
    planningMs: engine === 'postgres' ? 0.2 : null,
    executionMs: analyzed ? 2.5 : null,
    raw: { format: 'text', text: `${root.type}\n  -> ${scan.type} on ${relation.name}` },
    highlights: analyzed ? [{ nodeId: 'n2', kind: 'estimateMiss', ratio: 40 }] : [],
    truncated: false,
  };
}

/** SQLite has no EXPLAIN ANALYZE (DriverFeature `explainAnalyze`). */
export function checkAnalyze(engine: MockEngine): void {
  if (engine === 'sqlite') throw suiteError('UNSUPPORTED', 'SQLite plans statements without running them.');
}
