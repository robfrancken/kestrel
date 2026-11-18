import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { ExplainPlanSchema, type ObjectRef } from '@suite/contracts';
import { version } from '@duckdb/node-api';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { explainDuckdb, explainSql } from '../src/explain';
import { connectDuckdb, type DuckdbSession } from '../src/session';
import { captureName, EXPLAIN_QUERIES, nodes, type ExplainQuery } from './explain/support';
import { SETUP_SQL } from './setup-sql';
import { params, run } from './support';

// WP 5.4 plan §2.10, against the real engine: plans and analysed plans of the fixture queries. With
// SUITE_CAPTURE_EXPLAIN=1 this also writes explain/raw/ from this engine (see its README).

const signal = new AbortController().signal;
let session: DuckdbSession;
beforeAll(async () => {
  session = await connectDuckdb(params(), signal);
  for (const sql of SETUP_SQL) await run(session, sql);
});
afterAll(() => session.close());

const explain = (sql: string, analyze: boolean) => explainDuckdb(session, sql, { analyze, signal });
const count = async () => (await run(session, 'SELECT count(*) FROM suite_nokey')).rows[0]?.[0];

describe('explainDuckdb', () => {
  it('sends EXPLAIN (FORMAT JSON), or with ANALYZE, and reports the statement it sent', async () => {
    expect(explainSql('SELECT 1', false)).toBe('EXPLAIN (FORMAT JSON) SELECT 1');
    expect(explainSql('SELECT 1', true)).toBe('EXPLAIN (ANALYZE, FORMAT JSON) SELECT 1');
    const sent: string[] = [];
    await explainDuckdb(session, 'SELECT 1', {
      analyze: false,
      signal,
      onStatement: (s) => {
        sent.push(s.sql);
      },
    });
    expect(sent).toContain('EXPLAIN (FORMAT JSON) SELECT 1');
  });

  it('plans a write without running it, and runs it when analysing', async () => {
    const before = await count();
    const planned = await explain('DELETE FROM suite_nokey', false);
    expect(planned.analyzed).toBe(false);
    expect(await count()).toBe(before);
    await run(session, 'BEGIN');
    const analysed = await explain('DELETE FROM suite_nokey', true);
    expect(analysed.analyzed).toBe(true);
    expect(await count()).toBe(0);
    await run(session, 'ROLLBACK');
  });

  it('gives each analysed node its rows and its inclusive time', async () => {
    const plan = await explain(EXPLAIN_QUERIES.aggregate, true);
    expect(ExplainPlanSchema.parse(plan)).toBeDefined();
    expect(plan.executionMs).toBeGreaterThan(0);
    for (const node of nodes(plan.root)) {
      expect(node.actualRows, node.type).not.toBeNull();
      expect(node.actualTimeMs, node.type).toBeGreaterThanOrEqual(0);
      for (const child of node.children)
        expect(node.actualTimeMs!).toBeGreaterThanOrEqual(child.actualTimeMs!);
    }
  });

  it('marks a sequential scan as a full scan of its table', async () => {
    const plan = await explain(EXPLAIN_QUERIES.scan, false);
    const scan = nodes(plan.root).find((n) => n.type === 'SEQ_SCAN');
    expect(scan?.fullScan).toBe(true);
    expect(scan?.relation).toMatchObject<Partial<ObjectRef>>({
      schema: 'main',
      name: 'suite_big',
      kind: 'table',
    });
    expect(scan?.estimatedRows).toBeGreaterThan(0);
  });

  it.skipIf(process.env['SUITE_CAPTURE_EXPLAIN'] !== '1')(
    'captures explain/raw/ from this engine',
    async () => {
      const raw = join(import.meta.dirname, 'explain', 'raw');
      for (const query of Object.keys(EXPLAIN_QUERIES) as ExplainQuery[])
        for (const analyzed of [false, true]) {
          if (query === 'write') await run(session, 'BEGIN');
          const plan = await explain(EXPLAIN_QUERIES[query], analyzed);
          if (query === 'write') await run(session, 'ROLLBACK');
          writeFileSync(join(raw, captureName(version(), query, analyzed)), `${plan.raw.text}\n`);
        }
    },
  );
});
