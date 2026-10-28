import type { CellValue } from '@suite/contracts';
import type { DriverSession, ExecuteOptions, IntrospectionStatement } from '@suite/driver-api';
import { describe, expect, it } from 'vitest';

import { postgresCapabilitiesFor } from '../src/capabilities';
import { postgresDescriptor } from '../src/descriptor';
import { explainPostgres, explainSql } from '../src/explain';
import { postgresProfile } from '../src/profiles/postgres';

// explainPlan on Postgres (WP 5.9 plan, Task D1): one EXPLAIN statement through the session's own execute, reported
// to onStatement, its JSON cell normalised.

const PLAN = '[{"Plan": {"Node Type": "Result", "Plan Rows": 1, "Total Cost": 0.01}}]';

/** A session whose execute answers with `rows` and records what it was asked. */
function fakeSession(rows: CellValue[][]) {
  const calls: { sql: string; opts: ExecuteOptions }[] = [];
  const session = {
    async execute(sql: string, opts: ExecuteOptions) {
      calls.push({ sql, opts });
      opts.onColumns([{ name: 'QUERY PLAN', typeName: 'json', kind: 'json', nullable: null, source: null }]);
      if (rows.length > 0) await opts.onRows(rows);
      return { returnedRows: true, rowsAffected: rows.length, command: 'EXPLAIN', lastInsertId: null };
    },
  } as unknown as DriverSession;
  return { session, calls };
}

describe('explainSql', () => {
  it('asks for JSON with schemas, and runs the statement only under ANALYZE', () => {
    expect(explainSql('SELECT 1', false)).toBe('EXPLAIN (FORMAT JSON, VERBOSE) SELECT 1');
    expect(explainSql('SELECT 1', true)).toBe('EXPLAIN (FORMAT JSON, VERBOSE, ANALYZE, BUFFERS) SELECT 1');
  });
});

describe('explainPostgres', () => {
  it('runs one EXPLAIN through execute, reports it, and keeps the server text as raw', async () => {
    const { session, calls } = fakeSession([[{ $t: 'json', v: PLAN }]]);
    const reported: IntrospectionStatement[] = [];
    const signal = new AbortController().signal;
    const plan = await explainPostgres(session, 'SELECT 1', {
      analyze: false,
      signal,
      onStatement: (statement) => reported.push(statement),
    });
    expect(calls.map((c) => c.sql)).toEqual(['EXPLAIN (FORMAT JSON, VERBOSE) SELECT 1']);
    expect(calls[0]?.opts.signal).toBe(signal);
    expect(reported).toEqual([
      expect.objectContaining({ sql: 'EXPLAIN (FORMAT JSON, VERBOSE) SELECT 1', status: 'ok', rowCount: 1 }),
    ]);
    expect(plan).toMatchObject({
      engine: 'postgres',
      analyzed: false,
      root: { id: 'n1', type: 'Result' },
      raw: { format: 'json', text: PLAN },
      truncated: false,
    });
  });

  it('refuses an answer without a plan, and reports the statement as it ran', async () => {
    const reported: IntrospectionStatement[] = [];
    const { session } = fakeSession([]);
    await expect(
      explainPostgres(session, 'SELECT 1', {
        analyze: true,
        signal: new AbortController().signal,
        onStatement: (statement) => reported.push(statement),
      }),
    ).rejects.toMatchObject({ code: 'INTERNAL' });
    expect(reported).toEqual([expect.objectContaining({ status: 'ok', rowCount: 0 })]);
    const text = fakeSession([['not a json cell']]);
    await expect(
      explainPostgres(text.session, 'SELECT 1', { analyze: false, signal: new AbortController().signal }),
    ).rejects.toMatchObject({ code: 'INTERNAL' });
  });

  it('is the descriptor’s explainPlan, declared with ANALYZE on every version', () => {
    // The descriptor dispatches to the session's profile (CockroachDB's too, WP 5.6); Postgres's is explainPostgres.
    expect(postgresProfile.admin.explainPlan).toBe(explainPostgres);
    expect(typeof postgresDescriptor.explainPlan).toBe('function');
    for (const versionNumber of [110000, 140013, 180000, null])
      expect(postgresCapabilitiesFor({ version: '', versionNumber, flavor: null }).features).toEqual(
        expect.arrayContaining(['explainPlan', 'explainAnalyze']),
      );
  });
});
