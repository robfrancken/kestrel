import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { ExplainPlanSchema, type CellValue } from '@suite/contracts';
import type { IntrospectionStatement } from '@suite/driver-api';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { capabilitiesFor, sqliteDescriptor } from '../src/descriptor';
import { explainSql, explainSqlite, queryPlanCells } from '../src/explain';
import { OBJECTS_SQL } from '../src/introspect/objects';
import { connectSqlite, type SqliteSession } from '../src/session';
import { createSqliteFixture } from './conformance.fixture';
import { captureName, EXPLAIN_QUERIES, nodes } from './explain/support';
import { params, seedFile, signal, tempDir } from './support';

// explainPlan on SQLite (WP 5.9 plan, Task D3), on the driver's own engine and the conformance fixture's tables:
// one EXPLAIN QUERY PLAN through the session's execute, the catalog read that finds its relations, and what it
// refuses. SUITE_CAPTURE_EXPLAIN=1 rewrites explain/raw/ from this engine (see its README).

const RAW = path.join(import.meta.dirname, 'explain', 'raw');
const CAPTURE = process.env['SUITE_CAPTURE_EXPLAIN'] === '1';

let session: SqliteSession;
beforeAll(async () => {
  const setup = createSqliteFixture(tempDir('file')).setupSql.join(';\n');
  session = await connectSqlite(params({ file: seedFile(setup, 'explain.db', 'file') }), signal());
});
afterAll(() => session.close());

const plan = (sql: string, analyze = false) => explainSqlite(session, sql, { analyze, signal: signal() });
const scalar = async (sql: string): Promise<unknown> => Object.values((await session.run(sql))[0] ?? {})[0];

/** The capture file's text: one row per line. */
const captureText = (cells: CellValue[][]): string =>
  `[\n${cells.map((cells) => `  ${JSON.stringify(cells)}`).join(',\n')}\n]\n`;

describe('explainSql', () => {
  it('asks SQLite for the query plan, which never runs the statement', () => {
    expect(explainSql('SELECT 1')).toBe('EXPLAIN QUERY PLAN SELECT 1');
  });
});

describe('explainSqlite', () => {
  it.each(Object.entries(EXPLAIN_QUERIES))('plans the %s query', async (_, sql) => {
    const planned = await plan(sql);
    expect(ExplainPlanSchema.parse(planned)).toEqual(planned);
    expect(planned).toMatchObject({ engine: 'sqlite', analyzed: false, raw: { format: 'text' } });
    expect(planned.raw.text.startsWith('QUERY PLAN\n')).toBe(true);
  });

  it.each(Object.entries(EXPLAIN_QUERIES))(
    `${CAPTURE ? 'captures' : 'explain/raw holds'} this SQLite's own rows for the %s query`,
    async (query, sql) => {
      const file = path.join(RAW, captureName(session.server.version, query));
      const cells = await queryPlanCells(session, sql, { signal: signal() });
      if (CAPTURE) return writeFileSync(file, captureText(cells));
      expect(
        existsSync(file),
        `No capture for SQLite ${session.server.version}: run with SUITE_CAPTURE_EXPLAIN=1`,
      ).toBe(true);
      expect(captureText(cells)).toBe(readFileSync(file, 'utf8'));
    },
  );

  it('finds suite_big behind a full scan, and the table behind an alias', async () => {
    const scan = nodes((await plan(EXPLAIN_QUERIES.scan)).root).find((node) => node.type === 'SCAN');
    expect(scan).toMatchObject({
      relation: { connectionId: '', database: null, schema: null, name: 'suite_big', kind: 'table' },
      fullScan: true,
    });
    // The join reads `suite_orders o`: SQLite's line shows the alias, and the statement says what it stands for.
    const join = nodes((await plan(EXPLAIN_QUERIES.join)).root).find(
      (node) => node.detail === 'o USING COVERING INDEX suite_orders_customer_placed',
    );
    expect(join?.relation).toMatchObject({ name: 'suite_orders', kind: 'table' });
  });

  it('plans a write without running it', async () => {
    await plan("UPDATE suite_customers SET name = 'Changed' WHERE id = 1");
    expect(await scalar('SELECT name FROM suite_customers WHERE id = 1')).toBe('Ann');
  });

  it('reports the EXPLAIN and the catalog read that finds its relations', async () => {
    const statements: IntrospectionStatement[] = [];
    await explainSqlite(session, EXPLAIN_QUERIES.join, {
      analyze: false,
      signal: signal(),
      onStatement: (statement) => statements.push(statement),
    });
    expect(statements.map(({ sql, status }) => ({ sql, status }))).toEqual([
      { sql: explainSql(EXPLAIN_QUERIES.join), status: 'ok' },
      { sql: OBJECTS_SQL, status: 'ok' },
    ]);
    expect(statements[0]?.rowCount).toBe(4);
  });

  it('reads no catalog for a plan that scans no table', async () => {
    const statements: string[] = [];
    await explainSqlite(session, 'SELECT 1', {
      analyze: false,
      signal: signal(),
      onStatement: ({ sql }) => statements.push(sql),
    });
    expect(statements).toEqual([explainSql('SELECT 1')]);
  });

  it('analyze is unsupported, and runs nothing', async () => {
    const statements: string[] = [];
    await expect(
      explainSqlite(session, "UPDATE suite_customers SET name = 'Changed' WHERE id = 1", {
        analyze: true,
        signal: signal(),
        onStatement: ({ sql }) => statements.push(sql),
      }),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED' });
    expect(statements).toEqual([]);
    expect(await scalar('SELECT name FROM suite_customers WHERE id = 1')).toBe('Ann');
  });

  it('refuses a PRAGMA, which SQLite applies while it prepares it', async () => {
    await expect(plan('/* off */ PRAGMA foreign_keys = OFF')).rejects.toMatchObject({ code: 'UNSUPPORTED' });
    expect(await scalar('PRAGMA foreign_keys')).toBe(1);
  });

  it('the session refuses a second statement, and still works', async () => {
    await expect(plan('SELECT 1; PRAGMA foreign_keys = OFF')).rejects.toMatchObject({ code: 'QUERY_ERROR' });
    expect(await scalar('PRAGMA foreign_keys')).toBe(1);
    expect((await plan('SELECT 1')).root.children).toHaveLength(1);
  });

  it('stops when cancelled', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      explainSqlite(session, EXPLAIN_QUERIES.scan, { analyze: false, signal: controller.signal }),
    ).rejects.toMatchObject({ code: 'CANCELLED' });
  });
});

describe('the descriptor', () => {
  it('wires explainPlan and declares it, without explainAnalyze', () => {
    expect(sqliteDescriptor).toHaveProperty('explainPlan', explainSqlite);
    expect(sqliteDescriptor.info.capabilities.features).toEqual(['explainPlan']);
    for (const versionNumber of [3_030_000, 3_053_004, null])
      expect(capabilitiesFor({ version: 'x', versionNumber, flavor: null }).features).toEqual([
        'explainPlan',
      ]);
  });
});
