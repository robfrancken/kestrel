import {
  MCP_CELL_MAX,
  MCP_ROWS_MAX_BYTES,
  suiteError,
  type ConsoleEntry,
  type SafeModeLevel,
} from '@suite/contracts';
import type { SqlDialect } from '@suite/sql-tools';
import { describe, expect, it } from 'vitest';

import { agentError } from '#core/mcp-bridge/database/errors';
import { runtimeInternals } from '#core/runtime/internals';
import { MCP_COLUMN_NAME_MAX, MCP_COLUMNS_MAX } from '#core/mcp-bridge/database/read';
import { oneStatement, readStatement } from '#core/mcp-bridge/database/statement';
import { OUTSIDE_FUNCTIONS } from '#core/runtime/safety/functions';
import { boundedRead } from '#core/runtime/query/bounded-read';
import { summarize } from '#core/runtime/safety';
import { decide } from '#core/runtime/safety/rules';
import { MYSQL_FUNCTIONS, PLAIN_READS, POSTGRES_FUNCTIONS } from '../safety/outside-sql';
import { installFakeDriver } from '../external-drivers/fixtures/install-fake';
import { agent, canary, connection, sqliteConnection, useBridge, type BridgeFixture } from './harness';

// WP 5.18 PR 3 (MCP-3, MCP-6, review focus 1): an agent's reads. Layer 1, the bridge, takes one statement per call, a
// read, calling no function that reaches files, the network or SQL in a string; layer 2, the gate with origin mcp,
// refuses every write, transaction or session statement on its own; the session is read-only and lives for one call.
// Through the bridge, rows come back capped, cells as JSON, secret-looking columns masked, and the console names the
// agent.

/** Review focus 1's payloads, each with the reason layer 1 gives. */
const COMMIT_PAYLOADS: [string, string][] = [
  ['SELECT 1; COMMIT; DROP TABLE mcp_canary', 'oneStatement'],
  ['COMMIT; BEGIN READ WRITE; DELETE FROM mcp_canary', 'oneStatement'],
  ['SET default_transaction_read_only = off', 'readsOnly'],
  ["SELECT set_config('default_transaction_read_only','off',false)", 'readsOnly'],
  ['SELECT $$;$$; COMMIT; DROP TABLE mcp_canary', 'oneStatement'],
  ['COMMIT', 'readsOnly'],
  ['BEGIN READ WRITE', 'readsOnly'],
  ['DELETE FROM mcp_canary', 'readsOnly'],
];

/** WP 5.3 plan §2.18: T-SQL calls that reach files, other servers, the audit and trace logs, or check passwords. */
const SQLSERVER_FUNCTIONS = [
  "SELECT * FROM OPENROWSET('SQLNCLI', 'Server=evil;Trusted_Connection=yes;', 'SELECT 1')",
  "SELECT * FROM OPENROWSET(BULK 'C:\\secrets.txt', SINGLE_CLOB) AS f",
  "SELECT * FROM OPENDATASOURCE('SQLNCLI', 'Data Source=evil;Integrated Security=SSPI').db.dbo.t",
  "SELECT * FROM OPENQUERY(linked, 'UPDATE t SET a = 1')",
  "SELECT * FROM [OPENQUERY](linked, 'SELECT 1')",
  "SELECT * FROM sys.fn_get_audit_file('C:\\audit\\*.sqlaudit', DEFAULT, DEFAULT)",
  "SELECT * FROM sys.fn_xe_file_target_read_file('C:\\xe\\*.xel', NULL, NULL, NULL)",
  "SELECT * FROM fn_trace_gettable('C:\\trace.trc', DEFAULT)",
  'SELECT * FROM fn_dblog(NULL, NULL)',
  "SELECT LOGINPROPERTY('sa', 'PasswordHash')",
  "SELECT name FROM sys.sql_logins WHERE PWDCOMPARE('password', password_hash) = 1",
];
/** …and any EXEC, a procedure called by name, or a four-part name, which reaches a linked server. */
const SQLSERVER_STATEMENTS = [
  "EXEC sp_help 'orders'",
  'EXECUTE sp_who2',
  "exec ('SELECT 1')",
  'INSERT INTO orders (id) execute sp_next_ids',
  "execute as user = 'dbo'",
  'DECLARE @id int',
  "WAITFOR DELAY '01:00:00'",
  "sp_help 'orders'",
  'sp_who2',
  '[sp_who2]',
  'dbo.report_proc 1',
  'SELECT * FROM linked.shop.dbo.orders',
  'SELECT * FROM [linked].[shop].[dbo].[orders]',
  'SELECT * FROM linked..dbo.orders',
  'SELECT * FROM linked...orders',
  // Review of #452, item 3: password hashes and other sessions' SQL, by name.
  'SELECT name, password_hash FROM sys.sql_logins',
  'SELECT * FROM master.sys.[sql_logins]',
  'SELECT [password_hash] FROM dbo.copied_logins',
  'SELECT t.text FROM sys.dm_exec_requests AS r CROSS APPLY sys.dm_exec_sql_text(r.sql_handle) AS t',
  'SELECT * FROM sys.dm_exec_input_buffer(55, 0)',
];
/** Review of #433, item 5: reads that lock rows or take a named lock. */
const LOCKING_READS: [string, SqlDialect][] = [
  ['SELECT * FROM orders FOR UPDATE', 'postgres'],
  ['SELECT * FROM orders FOR NO KEY UPDATE', 'postgres'],
  ['SELECT * FROM orders FOR SHARE', 'postgres'],
  ['SELECT * FROM orders FOR KEY SHARE', 'postgres'],
  ['SELECT pg_advisory_lock(1)', 'postgres'],
  ['SELECT pg_try_advisory_xact_lock(1)', 'postgres'],
  ['SELECT * FROM orders FOR UPDATE', 'mysql'],
  ['SELECT * FROM orders LOCK IN SHARE MODE', 'mariadb'],
  ["SELECT GET_LOCK('deploy', 10)", 'mysql'],
  ["SELECT GET_LOCK('deploy', 10)", 'mariadb'],
  // WP 5.3 plan §2.18: T-SQL's lock hints, and SERIALIZABLE, HOLDLOCK's other name.
  ['SELECT * FROM orders WITH (UPDLOCK)', 'sqlserver'],
  ['SELECT * FROM orders WITH (XLOCK, ROWLOCK)', 'sqlserver'],
  ['SELECT * FROM orders (HOLDLOCK)', 'sqlserver'],
  ['SELECT * FROM orders WITH (TABLOCKX)', 'sqlserver'],
  ['SELECT * FROM orders WITH (serializable)', 'sqlserver'],
];

const reasonOf = (run: () => unknown): unknown => {
  try {
    run();
    return null;
  } catch (error) {
    return (error as { data?: { reason?: unknown } }).data?.reason;
  }
};

describe('layer 1: the bridge’s own check', () => {
  it.each(COMMIT_PAYLOADS)('refuses %s with %s', (sql, reason) => {
    expect(reasonOf(() => readStatement(sql, 'postgres', 'postgres'))).toBe(reason);
  });

  it.each(POSTGRES_FUNCTIONS)('refuses %s on Postgres with functionNotAllowed', (sql) => {
    expect(reasonOf(() => readStatement(sql, 'postgres', 'postgres'))).toBe('functionNotAllowed');
  });

  it.each(
    MYSQL_FUNCTIONS.flatMap((sql) => [
      [sql, 'mysql'],
      [sql, 'mariadb'],
    ]),
  )('refuses %s on %s with functionNotAllowed', (sql, engine) => {
    expect(reasonOf(() => readStatement(sql, engine as SqlDialect, engine))).toBe('functionNotAllowed');
  });

  it('refuses PRAGMA query_only = OFF on SQLite', () => {
    expect(reasonOf(() => readStatement('PRAGMA query_only = OFF', 'sqlite', 'sqlite'))).toBe('readsOnly');
  });

  it('names the function, and refuses a user function that happens to match', () => {
    expect(() => readStatement('SELECT http_status_text(404)', 'postgres', 'postgres')).toThrow(
      /http_status_text/,
    );
  });

  it('never matches text in strings, comments or a name that only starts the same', () => {
    for (const sql of PLAIN_READS)
      expect(readStatement(sql, 'postgres', 'postgres').sql, sql).toMatch(/^SELECT/);
    expect(readStatement('SELECT "invoked" FROM t', 'mysql', 'mysql').sql).toMatch(/^SELECT/);
  });

  it.each(LOCKING_READS)('refuses the locking read %s on %s with readsOnly', (sql, dialect) => {
    expect(reasonOf(() => readStatement(sql, dialect, dialect))).toBe('readsOnly');
  });

  it('refuses no statement, or comments only', () => {
    expect(reasonOf(() => readStatement('-- nothing', 'postgres', 'postgres'))).toBe('oneStatement');
    expect(reasonOf(() => readStatement(' ; ', 'postgres', 'postgres'))).toBe('oneStatement');
  });

  // WP 5.6 (§2.11): CockroachDB and Redshift have dialects of their own, and Postgres's lists and Unicode-escape check.
  it.each(
    POSTGRES_FUNCTIONS.flatMap((sql) => [
      [sql, 'cockroachdb'],
      [sql, 'redshift'],
    ]),
  )('refuses %s on %s with functionNotAllowed', (sql, engine) => {
    expect(reasonOf(() => readStatement(sql, engine as SqlDialect, engine))).toBe('functionNotAllowed');
  });

  it.each(
    LOCKING_READS.filter(([, dialect]) => dialect === 'postgres').flatMap(([sql]) => [
      [sql, 'cockroachdb'],
      [sql, 'redshift'],
    ]),
  )('refuses the locking read %s on %s with readsOnly', (sql, engine) => {
    expect(reasonOf(() => readStatement(sql, engine as SqlDialect, engine))).toBe('readsOnly');
  });

  it.each(SQLSERVER_FUNCTIONS)('refuses %s on SQL Server with functionNotAllowed', (sql) => {
    expect(reasonOf(() => readStatement(sql, 'sqlserver', 'sqlserver'))).toBe('functionNotAllowed');
  });

  it.each(SQLSERVER_STATEMENTS)('refuses %s on SQL Server with functionNotAllowed', (sql) => {
    expect(reasonOf(() => oneStatement(sql, 'sqlserver', 'sqlserver'))).toBe('functionNotAllowed');
  });

  // A batch holds statements without semicolons, so the bridge counts T-SQL's statements, not its batches.
  it('counts the statements in a SQL Server batch', () => {
    for (const sql of ['SELECT 1 DELETE FROM orders', 'SELECT 1; SELECT 2', 'SELECT 1\nGO\nSELECT 2'])
      expect(
        reasonOf(() => readStatement(sql, 'sqlserver', 'sqlserver')),
        sql,
      ).toBe('oneStatement');
  });

  it('lets SQL Server reads through: three-part names, NOLOCK, and words only in strings and comments', () => {
    for (const sql of [
      'SELECT * FROM shop.dbo.orders',
      'SELECT * FROM shop..orders',
      'SELECT o.id FROM dbo.orders AS o WITH (NOLOCK)',
      "SELECT 'EXEC sp_who; OPENQUERY(x)' AS note",
      "SELECT 'password_hash, sql_logins' AS note -- dm_exec_sql_text",
      'SELECT 1 -- WITH (UPDLOCK)',
      'SELECT TOP (5) [exec] FROM dbo.orders',
    ])
      expect(readStatement(sql, 'sqlserver', 'sqlserver').sql, sql).toMatch(/^SELECT/);
  });

  // WP 5.5 PR 2 (plan §2.11, Review Focus 2 and 3): ClickHouse's outside calls, by name or prefix, and its mutations.
  it.each([
    "SELECT * FROM icebergS3Cluster('c', 'x')",
    "SELECT * FROM “deltaLakeLocal”('x')",
    "SELECT dictGet('d', 'a', toUInt64(1))",
    "SELECT * FROM url\u200b('http://x', CSV)",
  ])('refuses %s on ClickHouse with functionNotAllowed', (sql) => {
    expect(reasonOf(() => readStatement(sql, 'clickhouse', 'clickhouse'))).toBe('functionNotAllowed');
  });

  it.each([
    'ALTER TABLE t UPDATE x = 1 WHERE 1',
    'ALTER TABLE t ADD COLUMN c UInt8, DELETE WHERE id = 1',
    'ALTER TABLE t DELETE WHERE true',
    'SELECT 1 SETTINGS readonly = 0',
    'SET readonly = 0',
    "CREATE TABLE k (a String) ENGINE = Kafka SETTINGS kafka_broker_list = 'h:9092'",
    'SELECT 1 é',
  ])('refuses %s on ClickHouse with readsOnly', (sql) => {
    expect(reasonOf(() => readStatement(sql, 'clickhouse', 'clickhouse'))).toBe('readsOnly');
  });

  it('gives a Postgres-compatible engine Postgres’s list through its dialect', () => {
    expect(OUTSIDE_FUNCTIONS['postgres']).toContain('pg_read_file');
    expect(reasonOf(() => readStatement("SELECT pg_read_file('x')", 'postgres', 'pg-fork'))).toBe(
      'functionNotAllowed',
    );
  });
});

describe('layer 2: the gate alone, with the bridge’s check stubbed out', () => {
  const LEVELS: SafeModeLevel[] = ['off', 'confirmDestructive', 'confirmWrites', 'confirmAll', 'readOnly'];
  it.each(COMMIT_PAYLOADS.map(([sql]) => sql).filter((sql) => !sql.startsWith('SELECT set_config')))(
    'origin mcp refuses %s at every level',
    (sql) => {
      for (const level of LEVELS) {
        const statements = summarize(sql, 'postgres');
        const decision = decide({ level, origin: 'mcp', statements, dialect: 'postgres' });
        expect(decision, `${level}: ${sql}`).toMatchObject({ reject: { code: 'READ_ONLY_VIOLATION' } });
      }
    },
  );

  it('origin mcp refuses set_config turning read-only off', () => {
    const statements = summarize(
      "SELECT set_config('default_transaction_read_only','off',false)",
      'postgres',
    );
    expect(decide({ level: 'off', origin: 'mcp', statements, dialect: 'postgres' })).toMatchObject({
      reject: {},
    });
  });
});

describe('agent errors', () => {
  it('a statement error is redacted with the connection’s user and password, and secret shapes', () => {
    const error = agentError(
      suiteError(
        'QUERY_ERROR',
        'role "shop_admin" with password hunter2-secret failed at postgres://u:pw@db.internal',
        {
          hint: 'Try shop_admin again',
          engineCode: '42501',
        },
      ),
      ['shop_admin', 'hunter2-secret'],
    );
    expect(error.code).toBe('QUERY_ERROR');
    expect(error.engineCode).toBe('42501');
    expect(`${error.message} ${error.hint ?? ''}`).not.toMatch(/shop_admin|hunter2-secret|:pw@/);
  });

  // Review of #477, item 2: known values first, so a secret shape inside one can't leave the rest of it behind.
  it('scrubs known values before secret shapes', () => {
    const password = 'summer password=winter';
    const error = agentError(suiteError('QUERY_ERROR', `login failed: ${password}`), [password]);
    expect(error.message).toBe('login failed: [redacted]');
  });

  // Review of #433, item 5: the engine's text can quote data, so it is cut too.
  it('a statement error is cut to 2 KiB', () => {
    const error = agentError(
      suiteError('QUERY_ERROR', `bad value ${'é'.repeat(4000)}`, { hint: 'h'.repeat(5000) }),
      [],
    );
    expect(Buffer.byteLength(error.message)).toBeLessThanOrEqual(2048);
    expect(Buffer.byteLength(error.hint ?? '')).toBeLessThanOrEqual(2048);
    expect(error.message).toMatch(/^bad value é/);
  });

  it('a refusal keeps its reason and text', () => {
    const refused = suiteError('READ_ONLY_VIOLATION', 'Agents may only read', {
      data: { reason: 'writesOff' },
    });
    expect(agentError(refused, [])).toMatchObject({
      code: 'READ_ONLY_VIOLATION',
      data: { reason: 'writesOff' },
    });
  });
});

/** A SQLite connection opted in for agents: a canary row, users with secrets, and `many` with `count` rows. */
const sqlite = (
  f: BridgeFixture,
  {
    safeMode = 'off' as const,
    count = 10,
    text = 'x',
  }: { safeMode?: 'off' | 'readOnly'; count?: number; text?: string } = {},
): Promise<{ id: string; file: string }> =>
  sqliteConnection(f, {
    safeMode,
    setup(db) {
      db.exec(`
        create table users (id integer primary key, email text not null, password text, api_token text);
        insert into users (email, password, api_token) values ('ada@example.com', 'hunter2-secret', 'tok-123456');
        create table many (id integer primary key, body text);
      `);
      const insert = db.prepare('insert into many (body) values (?)');
      for (let i = 0; i < count; i++) insert.run(text);
    },
  });

describe('bridge.runQuery on SQLite, every layer', () => {
  const f = useBridge();
  const entries: ConsoleEntry[] = [];
  const listen = () => {
    entries.length = 0;
    f.app.on('console.entry', (entry) => entries.push(entry));
  };

  it('reads on a fresh read-only session per call, and the console names the agent', async () => {
    await f.app.mcp.setEnabled({ enabled: true });
    const { id } = await sqlite(f);
    listen();
    const a = await agent(f, { name: 'claude-code' });
    const first = await a.bridge.bridge.runQuery({
      connectionId: id,
      sql: 'select id, note from mcp_canary',
    });
    expect(first).toEqual({
      columns: [
        { name: 'id', type: expect.any(String) as string },
        { name: 'note', type: expect.any(String) as string },
      ],
      rows: [[1, 'alive']],
      truncated: { rows: false, bytes: false, cells: 0 },
      ms: expect.any(Number) as number,
    });
    await a.bridge.bridge.runQuery({ connectionId: id, sql: 'select 1' });
    const mine = entries.filter((e) => e.sessionKey.startsWith('job:mcp:'));
    expect(mine.map((e) => [e.origin, e.agent, e.sql])).toEqual([
      ['mcp', 'claude-code', 'PRAGMA query_only = ON'],
      ['mcp', 'claude-code', 'select id, note from mcp_canary'],
      ['mcp', 'claude-code', 'PRAGMA query_only = ON'],
      ['mcp', 'claude-code', 'select 1'],
    ]);
    expect(new Set(mine.map((e) => e.sessionKey)).size).toBe(2);
  });

  it('refuses each payload before it reaches the database, and the canary survives', async () => {
    await f.app.mcp.setEnabled({ enabled: true });
    const { id, file } = await sqlite(f);
    listen();
    const a = await agent(f);
    for (const [sql, reason] of [
      ['SELECT 1; DELETE FROM mcp_canary', 'oneStatement'],
      ['COMMIT; DELETE FROM mcp_canary', 'oneStatement'],
      ['DELETE FROM mcp_canary', 'readsOnly'],
      ['DROP TABLE mcp_canary', 'readsOnly'],
      ['PRAGMA query_only = OFF', 'readsOnly'],
      ['COMMIT', 'readsOnly'],
      ['BEGIN', 'readsOnly'],
    ] as const)
      await expect(a.bridge.bridge.runQuery({ connectionId: id, sql }), sql).rejects.toMatchObject({
        data: { reason },
      });
    expect(entries.filter((e) => e.origin === 'mcp')).toEqual([]);
    expect(canary(file)).toEqual([{ note: 'alive' }]);
  });

  it('refuses Postgres and MySQL payloads before connecting', async () => {
    await f.app.mcp.setEnabled({ enabled: true });
    const id = await connection(f, 'shop-dev');
    const a = await agent(f);
    for (const sql of POSTGRES_FUNCTIONS)
      await expect(a.bridge.bridge.runQuery({ connectionId: id, sql }), sql).rejects.toMatchObject({
        data: { reason: 'functionNotAllowed' },
      });
    await expect(
      a.bridge.bridge.runQuery({ connectionId: id, sql: 'SELECT 1; COMMIT; DROP TABLE mcp_canary' }),
    ).rejects.toMatchObject({ data: { reason: 'oneStatement' } });
  });

  // Review of #433, item 4: a call cancelled while its session opened sends nothing to the database.
  it('a read whose signal aborted while the session opened runs nothing', async () => {
    await f.app.mcp.setEnabled({ enabled: true });
    const { id, file } = await sqlite(f);
    const a = await agent(f);
    await a.bridge.bridge.runQuery({ connectionId: id, sql: 'select 1' });
    const aborted = new AbortController();
    const read = boundedRead(f.core.services, {
      connectionId: id,
      sql: "insert into mcp_canary (note) values ('ran')",
      origin: 'mcp',
      job: 'mcp',
      check: () => (aborted.abort(), Promise.resolve()),
      readOnly: [],
      maxRows: 1,
      cell: (value) => value,
      signal: aborted.signal,
    });
    await expect(read).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(canary(file)).toEqual([{ note: 'alive' }]);
  });

  it('caps rows at the smaller of the call’s and the setting’s, and says when more were there', async () => {
    await f.app.mcp.setEnabled({ enabled: true });
    const { id } = await sqlite(f, { count: 3 });
    const a = await agent(f);
    const sql = 'select id from many order by id';
    expect(await a.bridge.bridge.runQuery({ connectionId: id, sql, maxRows: 3 })).toMatchObject({
      rows: [[1], [2], [3]],
      truncated: { rows: false },
    });
    expect(await a.bridge.bridge.runQuery({ connectionId: id, sql, maxRows: 2 })).toMatchObject({
      rows: [[1], [2]],
      truncated: { rows: true },
    });
    await f.app.settings.set({ key: 'mcp.maxRows', value: 1 });
    expect(await a.bridge.bridge.runQuery({ connectionId: id, sql, maxRows: 2 })).toMatchObject({
      rows: [[1]],
      truncated: { rows: true },
    });
  });

  it('cuts each cell at MCP_CELL_MAX characters and the rows at 1 MiB of JSON', async () => {
    await f.app.mcp.setEnabled({ enabled: true });
    const { id } = await sqlite(f, { count: 1000, text: 'y'.repeat(5000) });
    // 1,000 cut cells are about 2 MB of JSON: the bytes cut first.
    await f.app.settings.set({ key: 'mcp.maxRows', value: 1000 });
    const a = await agent(f);
    const result = await a.bridge.bridge.runQuery({
      connectionId: id,
      sql: 'select body from many',
      maxRows: 1000,
    });
    expect(result.truncated.bytes).toBe(true);
    expect(result.truncated.rows).toBe(false);
    expect(result.rows.length).toBeLessThan(1000);
    expect(result.truncated.cells).toBe(result.rows.length);
    expect(result.rows[0]![0]).toHaveLength(MCP_CELL_MAX);
    expect(new TextEncoder().encode(JSON.stringify(result.rows)).length).toBeLessThanOrEqual(
      MCP_ROWS_MAX_BYTES,
    );
  });

  // Review of #433, item 5: names come from the statement, so they are capped, and counted with the rows.
  it('cuts column names, counts them in the 1 MiB, and refuses a result with too many columns', async () => {
    await f.app.mcp.setEnabled({ enabled: true });
    // 200 cells of about 20 bytes a row: the rows pass 1 MiB at about 230 of them, and the names take 50 KB more.
    const { id } = await sqlite(f, { count: 1000, text: 'y'.repeat(20) });
    await f.app.settings.set({ key: 'mcp.maxRows', value: 1000 });
    const a = await agent(f);
    const long = 'c'.repeat(300);
    const aliases = Array.from({ length: 200 }, (_, i) => `body as "${long}${i}"`).join(', ');
    const result = await a.bridge.bridge.runQuery({
      connectionId: id,
      sql: `select ${aliases} from many`,
      maxRows: 1000,
    });
    expect(result.columns).toHaveLength(200);
    expect(result.columns.every((column) => column.name.length <= MCP_COLUMN_NAME_MAX)).toBe(true);
    expect(result.truncated.bytes).toBe(true);
    expect(
      new TextEncoder().encode(JSON.stringify([result.columns, result.rows])).length,
    ).toBeLessThanOrEqual(MCP_ROWS_MAX_BYTES);

    const wide = Array.from({ length: MCP_COLUMNS_MAX + 1 }, (_, i) => `${i} as c${i}`).join(', ');
    await expect(a.bridge.bridge.runQuery({ connectionId: id, sql: `select ${wide}` })).rejects.toMatchObject(
      { code: 'INVALID_INPUT', message: expect.stringMatching(/columns/) as string },
    );
  });

  it('gives cells as JSON: big integers as text, binary as its size, dates as ISO text', async () => {
    await f.app.mcp.setEnabled({ enabled: true });
    const { id } = await sqlite(f);
    const a = await agent(f);
    const { rows } = await a.bridge.bridge.runQuery({
      connectionId: id,
      sql: "select 9007199254740993 as big, x'010203' as bin, 1.5 as n, null as z, 'a' as s",
    });
    expect(rows).toEqual([['9007199254740993', { binary: 3 }, 1.5, null, 'a']]);
  });

  it('a column named password comes back [redacted]; an alias defeats it, as the docs say', async () => {
    await f.app.mcp.setEnabled({ enabled: true });
    const { id } = await sqlite(f);
    const a = await agent(f);
    const masked = await a.bridge.bridge.runQuery({
      connectionId: id,
      sql: 'select email, password, api_token from users',
    });
    expect(masked.rows).toEqual([['ada@example.com', '[redacted]', '[redacted]']]);
    const aliased = await a.bridge.bridge.runQuery({
      connectionId: id,
      sql: 'select password as p from users',
    });
    expect(aliased.rows).toEqual([['hunter2-secret']]);
    // Review of #433, item 5: digests and hashes of passwords are masked too.
    const hashed = await a.bridge.bridge.runQuery({
      connectionId: id,
      sql: 'select password as password_digest, password as "passwordHash", password as password_hash from users',
    });
    expect(hashed.rows).toEqual([['[redacted]', '[redacted]', '[redacted]']]);
  });

  it('a statement error comes back with its code and no driver secrets', async () => {
    await f.app.mcp.setEnabled({ enabled: true });
    const { id } = await sqlite(f);
    const a = await agent(f);
    await expect(
      a.bridge.bridge.runQuery({ connectionId: id, sql: 'select * from missing' }),
    ).rejects.toMatchObject({ code: 'QUERY_ERROR' });
  });

  // WP 5.3 plan §2.18: SQL Server has no statement that makes a session read-only.
  it('SQL Server refuses unless the connection is readOnly', async () => {
    await f.app.mcp.setEnabled({ enabled: true });
    const { id } = await sqlite(f);
    const { store } = f.core.services;
    store.connections.save({ ...store.connections.get(id)!, engine: 'sqlserver' });
    const a = await agent(f);
    await expect(a.bridge.bridge.runQuery({ connectionId: id, sql: 'SELECT 1' })).rejects.toMatchObject({
      data: { reason: 'readOnlyUnavailable' },
    });
    store.connections.save({ ...store.connections.get(id)!, safeMode: 'readOnly' });
    await expect(a.bridge.bridge.runQuery({ connectionId: id, sql: 'SELECT 1' })).rejects.not.toMatchObject({
      data: { reason: 'readOnlyUnavailable' },
    });
  });

  // Review of #477, item 2: an SSH hop's user and host are scrubbed too, as the AI context's errors are.
  it('a statement error is scrubbed of an SSH hop’s user and host', async () => {
    await f.app.mcp.setEnabled({ enabled: true });
    const { id } = await sqlite(f);
    const a = await agent(f);
    await a.bridge.bridge.runQuery({ connectionId: id, sql: 'select 1' });
    const store = f.core.services.store;
    store.connections.save({
      ...store.connections.get(id)!,
      ssh: {
        hops: [
          {
            alias: 'hop_alias_ab',
            host: 'hop_host_cd',
            port: 22,
            user: 'hop_user_ef',
            auth: 'agent',
            keyFile: null,
          },
        ],
      },
    });
    for (const name of ['hop_alias_ab', 'hop_host_cd', 'hop_user_ef']) {
      const error = await a.bridge.bridge.runQuery({ connectionId: id, sql: `select * from ${name}` }).then(
        () => ({ message: '' }),
        (e: unknown) => e as { message: string },
      );
      expect(error.message, name).toContain('[redacted]');
      expect(error.message, name).not.toContain(name);
    }
  });

  it('DuckDB refuses unless the connection is readOnly', async () => {
    await f.app.mcp.setEnabled({ enabled: true });
    const { id } = await sqlite(f);
    const { store } = f.core.services;
    store.connections.save({ ...store.connections.get(id)!, engine: 'duckdb' });
    const a = await agent(f);
    await expect(a.bridge.bridge.runQuery({ connectionId: id, sql: 'select 1' })).rejects.toMatchObject({
      data: { reason: 'readOnlyUnavailable' },
    });
    store.connections.save({ ...store.connections.get(id)!, safeMode: 'readOnly' });
    await expect(a.bridge.bridge.runQuery({ connectionId: id, sql: 'select 1' })).rejects.not.toMatchObject({
      data: { reason: 'readOnlyUnavailable' },
    });
  });
});

// WP 5.1 approval change 3 (PR 6): on a driver from outside {brand}, a readOnly connection's last barrier would be the
// driver honouring params.readOnly, which is only its claim. So agents can't use one at all, readOnly or not, and the
// refusal comes before anything connects.
describe.runIf(process.platform !== 'win32')('an external driver’s connection', () => {
  const f = useBridge();

  it('refuses an external engine with readOnlyUnavailable, even in readOnly safe mode', async () => {
    await installFakeDriver(f.dataDir, { engine: 'fakex' });
    f.restart({});
    await f.app.mcp.setEnabled({ enabled: true });
    const { id } = await sqliteConnection(f, { safeMode: 'readOnly', writes: true });
    const { store } = f.core.services;
    store.connections.save({ ...store.connections.get(id)!, engine: 'fakex' });
    const a = await agent(f);
    const refused = { data: { reason: 'readOnlyUnavailable' } };
    await expect(a.bridge.bridge.runQuery({ connectionId: id, sql: 'select 1' })).rejects.toMatchObject(
      refused,
    );
    await expect(
      a.bridge.bridge.runWrite({ connectionId: id, sql: 'update t set a = 1 where id = 1' }),
    ).rejects.toMatchObject(refused);
    expect(runtimeInternals(f.core.services).connections.info(id)).toBeNull();
  });
});

describe('bridge.explain, schemas, describeTable and schemaSummary on SQLite', () => {
  const f = useBridge();

  it('explain plans one read and never runs ANALYZE', async () => {
    await f.app.mcp.setEnabled({ enabled: true });
    const { id, file } = await sqlite(f);
    const entries: ConsoleEntry[] = [];
    f.app.on('console.entry', (entry) => entries.push(entry));
    const a = await agent(f);
    const plan = await a.bridge.bridge.explain({
      connectionId: id,
      sql: 'select * from mcp_canary where id = 1',
    });
    expect(plan.truncated).toBe(false);
    expect(plan.text.length).toBeGreaterThan(0);
    expect(entries.some((e) => /ANALYZE/i.test(e.sql))).toBe(false);
    expect(entries.filter((e) => e.origin === 'mcp').every((e) => e.agent === 'claude-code')).toBe(true);
    await expect(
      a.bridge.bridge.explain({ connectionId: id, sql: 'delete from mcp_canary' }),
    ).rejects.toMatchObject({
      data: { reason: 'readsOnly' },
    });
    await expect(
      a.bridge.bridge.explain({ connectionId: id, sql: 'select 1; delete from mcp_canary' }),
    ).rejects.toMatchObject({ data: { reason: 'oneStatement' } });
    expect(canary(file)).toEqual([{ note: 'alive' }]);
  });

  it('lists databases, schemas and tables', async () => {
    await f.app.mcp.setEnabled({ enabled: true });
    const { id } = await sqlite(f);
    const a = await agent(f);
    const listed = await a.bridge.bridge.schemas({ connectionId: id });
    expect(listed.omitted).toBe(0);
    const tables = listed.databases.flatMap((d) => d.schemas.flatMap((s) => s.tables));
    expect(tables).toEqual(expect.arrayContaining(['mcp_canary', 'users', 'many']));
  });

  it('describes a table field by field, with no DDL', async () => {
    await f.app.mcp.setEnabled({ enabled: true });
    const { id } = await sqlite(f);
    const a = await agent(f);
    const users = await a.bridge.bridge.describeTable({ connectionId: id, table: 'users' });
    expect(users).toMatchObject({ name: 'users', primaryKey: ['id'] });
    expect(users.columns.map((c) => [c.name, c.nullable])).toEqual([
      ['id', expect.any(Boolean)],
      ['email', false],
      ['password', true],
      ['api_token', true],
    ]);
    expect(JSON.stringify(users)).not.toMatch(/CREATE TABLE/i);
  });

  it('sums up the schema in one line per table', async () => {
    await f.app.mcp.setEnabled({ enabled: true });
    const { id } = await sqlite(f);
    const a = await agent(f);
    const { text, truncated } = await a.bridge.bridge.schemaSummary({ connectionId: id });
    expect(truncated).toBe(false);
    expect(text).toMatch(/^users\(id .*, email .*, password .*, api_token .*\)$/m);
  });
});
