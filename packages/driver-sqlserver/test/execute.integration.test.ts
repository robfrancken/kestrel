import type { CellValue } from '@suite/contracts';
import { afterAll, describe, expect, it } from 'vitest';

import { closeAll, connect, SERVER } from './servers';
import { run } from './support';

// WP 5.3 plan Task 3.3 against SQL Server 2022: batches, temporary tables, OUTPUT, parameters and exact values.

afterAll(closeAll);

const rowsOf = async (sql: string, params?: readonly CellValue[]) => {
  const session = await connect();
  return (await run(session, sql, params ? { params } : {})).batches.flat();
};

describe.skipIf(SERVER === null)('execute: SQL Server 2022', () => {
  it('runs a script with variables and no GO as one batch (Review Focus 1)', async () => {
    const session = await connect();
    await run(
      session,
      "CREATE TABLE #t (id int, name nvarchar(10)); INSERT INTO #t VALUES (1, N'a'), (2, N'b')",
    );
    const ran = await run(session, 'DECLARE @id int = 2; SELECT name FROM #t WHERE id = @id;');
    expect(ran.batches.flat()).toEqual([['b']]);
  });

  it('keeps temporary tables and settings between batches', async () => {
    const session = await connect();
    await run(session, 'CREATE TABLE #kept (a int); SET NOCOUNT ON');
    const ran = await run(session, 'INSERT INTO #kept VALUES (1)');
    expect(ran.result.rowsAffected).toBeNull();
    expect((await run(session, 'SELECT COUNT(*) FROM #kept')).batches.flat()).toEqual([[1]]);
  });

  it('returns the rows OUTPUT gives, and counts them as changed', async () => {
    const session = await connect();
    await run(session, 'CREATE TABLE #o (id int IDENTITY PRIMARY KEY, name nvarchar(10))');
    const ran = await run(
      session,
      "INSERT INTO #o (name) OUTPUT inserted.id, inserted.name VALUES (N'x'), (N'y')",
    );
    expect(ran.result).toMatchObject({ returnedRows: true, rowsAffected: 2, command: 'INSERT' });
    expect(ran.batches.flat()).toEqual([
      [1, 'x'],
      [2, 'y'],
    ]);
  });

  it('shows the first result set and says how many more there were', async () => {
    const session = await connect();
    const ran = await run(session, 'SELECT 1 AS a SELECT 2 AS b SELECT 3 AS c');
    expect(ran.batches.flat()).toEqual([[1]]);
    expect(ran.notices[0]).toMatch(/^This batch returned 2 more result sets/);
  });

  it('round-trips each kind of parameter through SELECT ?', async () => {
    const values: [CellValue, CellValue][] = [
      [42, 42],
      [true, true],
      [1.5, 1.5],
      ['café 🦅', 'café 🦅'],
      [
        { $t: 'bigint', v: '-9223372036854775808' },
        { $t: 'bigint', v: '-9223372036854775808' },
      ],
      [
        { $t: 'bytes', base64: '3q2+7w==' },
        { $t: 'bytes', base64: '3q2+7w==' },
      ],
      [null, null],
    ];
    for (const [value, expected] of values)
      expect((await rowsOf('SELECT ? AS v', [value]))[0]?.[0], JSON.stringify(value)).toEqual(expected);
    expect(
      await rowsOf('SELECT CAST(? AS decimal(38,18)), CAST(? AS date), CAST(? AS datetimeoffset(7))', [
        { $t: 'decimal', v: '-12345678901234567890.123456789012345678' },
        { $t: 'date', v: '2026-10-28' },
        { $t: 'timestamp', v: '2026-10-28 12:34:56.1234567 +10:00', tz: true },
      ]),
    ).toEqual([
      [
        { $t: 'decimal', v: '-12345678901234567890.123456789012345678' },
        { $t: 'date', v: '2026-10-28' },
        { $t: 'timestamp', v: '2026-10-28 12:34:56.1234567 +10:00', tz: true },
      ],
    ]);
  });

  it('reads every value exactly', async () => {
    const [row] = await rowsOf(`SELECT
      CAST(-9223372036854775808 AS bigint), CAST(-12345678901234567890.123456789012345678 AS decimal(38,18)),
      CAST(922337203685477.5807 AS money), CAST(-214748.3648 AS smallmoney),
      CAST('0001-01-01' AS date), CAST('23:59:59.9999999' AS time(7)), CAST('2026-10-28 12:34:56.997' AS datetime),
      CAST('9999-12-31 23:59:59.9999999' AS datetime2(7)),
      CAST('0001-01-01 00:00:00.0000000 -05:30' AS datetimeoffset(7)), CAST(0xDEADBEEF AS varbinary(4)),
      CAST(N'<a b="1"/>' AS xml), CAST(42 AS sql_variant)`);
    expect(row).toEqual([
      { $t: 'bigint', v: '-9223372036854775808' },
      { $t: 'decimal', v: '-12345678901234567890.123456789012345678' },
      { $t: 'decimal', v: '922337203685477.5807' },
      { $t: 'decimal', v: '-214748.3648' },
      { $t: 'date', v: '0001-01-01' },
      { $t: 'time', v: '23:59:59.9999999' },
      { $t: 'timestamp', v: '2026-10-28 12:34:56.997', tz: false },
      { $t: 'timestamp', v: '9999-12-31 23:59:59.9999999', tz: false },
      { $t: 'timestamp', v: '0001-01-01 00:00:00.0000000 -05:30', tz: true },
      { $t: 'bytes', base64: '3q2+7w==' },
      { $t: 'other', v: '<a b="1"/>', typeName: 'xml' },
      { $t: 'other', v: '42', typeName: 'sql_variant' },
    ]);
  });

  it("runs the core's transaction control", async () => {
    const session = await connect();
    await run(session, 'CREATE TABLE #tx (a int)');
    await run(session, 'BEGIN');
    expect(session.transactionState()).toBe('active');
    await run(session, 'INSERT INTO #tx VALUES (1)');
    await run(session, 'SAVEPOINT suite_sp');
    await run(session, 'INSERT INTO #tx VALUES (2)');
    await run(session, 'ROLLBACK TO SAVEPOINT suite_sp');
    await run(session, 'RELEASE SAVEPOINT suite_sp');
    await run(session, 'COMMIT');
    expect(session.transactionState()).toBe('idle');
    expect((await run(session, 'SELECT a FROM #tx')).batches.flat()).toEqual([[1]]);
  });

  it('plans a batch without running it', async () => {
    const session = await connect();
    await run(session, 'CREATE TABLE #p (a int)');
    const ran = await run(session, 'EXPLAIN INSERT INTO #p VALUES (1) SELECT a FROM #p');
    expect(ran.batches.flat()).toHaveLength(2);
    expect((await run(session, 'SELECT COUNT(*) FROM #p')).batches.flat()).toEqual([[0]]);
  });
});
