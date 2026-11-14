import { randomBytes } from 'node:crypto';

import { ExplainPlanSchema } from '@suite/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { explainSqlserver } from '../src/explain';
import type { SqlserverSession } from '../src/session';
import { connect, SERVER } from './servers';
import { run } from './support';

// WP 5.3 plan Task 4.3 against SQL Server 2022 (MSSQL-6): the server's own plans normalise, and a plan-only EXPLAIN
// runs nothing, not an INSERT, a procedure that inserts, or NEXT VALUE FOR.

describe.skipIf(SERVER === null)('plans: SQL Server 2022', () => {
  const name = `suite_explain_${randomBytes(4).toString('hex')}`;
  let admin: SqlserverSession;
  let session: SqlserverSession;
  const signal = new AbortController().signal;
  const scalar = async (sql: string) => (await run(session, sql)).batches.flat()[0]?.[0];

  beforeAll(async () => {
    admin = await connect();
    await run(admin, `CREATE DATABASE [${name}]`);
    session = await connect({ database: name });
    await run(session, 'CREATE TABLE t (id int IDENTITY PRIMARY KEY, label nvarchar(50))');
    await run(
      session,
      "INSERT INTO t (label) SELECT TOP (1000) N'row ' + CAST(object_id AS nvarchar(20)) FROM sys.all_objects",
    );
    await run(session, 'CREATE SEQUENCE s START WITH 1');
    await run(session, "CREATE PROCEDURE p AS INSERT INTO t (label) VALUES (N'from p')");
  }, 120_000);
  afterAll(async () => {
    await session.close();
    await run(
      admin,
      `ALTER DATABASE [${name}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [${name}]`,
    );
    await admin.close();
  }, 120_000);

  it('normalises an estimated and an actual plan', async () => {
    const estimated = await explainSqlserver(session, "SELECT * FROM t WHERE label = N'row 5'", {
      analyze: false,
      signal,
    });
    expect(ExplainPlanSchema.parse(estimated)).toEqual(estimated);
    expect(estimated.root.children[0]?.fullScan).toBe(true);
    await run(session, 'BEGIN');
    const actual = await explainSqlserver(session, 'SELECT COUNT(*) FROM t', { analyze: true, signal });
    await run(session, 'ROLLBACK');
    expect(actual.analyzed).toBe(true);
    expect(actual.root.children[0]?.actualRows).not.toBeNull();
  });

  it('runs nothing it plans: an INSERT, a procedure that inserts, and NEXT VALUE FOR', async () => {
    const rows = await scalar('SELECT COUNT(*) FROM t');
    const sequence = await scalar(
      "SELECT CAST(current_value AS bigint) FROM sys.sequences WHERE name = N's'",
    );
    for (const sql of ["INSERT INTO t (label) VALUES (N'planned')", 'EXEC p', 'SELECT NEXT VALUE FOR s']) {
      await explainSqlserver(session, sql, { analyze: false, signal });
      await run(session, `EXPLAIN ${sql}`);
    }
    expect(await scalar('SELECT COUNT(*) FROM t')).toBe(rows);
    expect(await scalar("SELECT CAST(current_value AS bigint) FROM sys.sequences WHERE name = N's'")).toEqual(
      sequence,
    );
  });

  it('leaves the session running statements afterwards', async () => {
    await run(session, 'EXPLAIN SELECT 1');
    expect(await scalar('SELECT 1')).toBe(1);
  });
});
