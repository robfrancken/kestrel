import { suiteError, type ExplainExport, type ExplainPlan, type ObjectRef } from '@suite/contracts';

import type { MockEngine } from '../fixtures/engines';
import { bigPlan } from '../fixtures/explain/big';
import { rawText } from '../fixtures/explain/nodes';
import { threeLevelPlan } from '../fixtures/explain/three-level';
import type { MockState } from './state';

// explain.* (WP 4.1 for WPs 5.9 and 5.10, plan semantics from WP 5.9 PR A): the fixture plans, shaped like each
// engine's own, over the table the statement names. The mock runs nothing: an ANALYZE plan only fills in the actual
// numbers. Relations carry the connection and the session's database, as the core fills them in.

const TABLE = /\b(?:from|into|update|join)\s+((?:"[^"]+"|`[^`]+`|\w+)(?:\.(?:"[^"]+"|`[^`]+`|\w+))?)/i;

/** The table a statement names, unquoted and without its schema; `orders` when it names none. */
function tableOf(sql: string): string {
  const name = TABLE.exec(sql)?.[1]?.split('.').at(-1) ?? 'orders';
  return name.replace(/^["`]|["`]$/g, '');
}

/** The plan-only EXPLAIN the engine's Dialect.explain writes, which the gate judges as the read it is (5.9 §2.1). */
export function explainText(engine: MockEngine, sql: string): string {
  return `${engine === 'sqlite' ? 'EXPLAIN QUERY PLAN' : 'EXPLAIN'} ${sql}`;
}

export function mockPlan(
  engine: MockEngine,
  sql: string,
  analyzed: boolean,
  at: { connectionId: string; database: string | null; big: boolean },
): ExplainPlan {
  const relation = (name: string): ObjectRef => ({
    connectionId: at.connectionId,
    database: at.database,
    schema: engine === 'postgres' ? 'public' : null,
    name,
    kind: 'table',
  });
  const { root, highlights } = at.big
    ? { root: bigPlan({ analyzed, relation }), highlights: [] }
    : threeLevelPlan({
        engine,
        table: tableOf(sql),
        write: /^\s*(insert|update|delete|merge|replace)\b/i.test(sql),
        analyzed,
        relation,
      });
  return {
    engine,
    analyzed,
    root,
    planningMs: engine === 'postgres' ? 0.4 : null,
    executionMs: analyzed ? (root.actualTimeMs ?? 0) + 0.3 : null,
    raw: { format: 'text', text: rawText(root) },
    highlights,
    truncated: false,
  };
}

/** SQLite has no EXPLAIN ANALYZE (DriverFeature `explainAnalyze`). */
export function checkAnalyze(engine: MockEngine): void {
  if (engine === 'sqlite') throw suiteError('UNSUPPORTED', 'SQLite plans statements without running them.');
}

/**
 * explain.export into the mock's pretend file system. The params schema already refused relative paths, an
 * extension that isn't the format's, oversized data and a PNG that isn't base64; the mock has no save dialog, so every
 * absolute path counts as chosen.
 */
export function exportPlan(mock: MockState, { path, data }: ExplainExport): void {
  mock.files.set(path, data);
}
