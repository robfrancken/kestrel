import path from 'node:path';

import Database from 'better-sqlite3';
import {
  MCP_CELL_MAX,
  MCP_ROWS_MAX_BYTES,
  suiteError,
  type ConsoleEntry,
  type SafeModeLevel,
} from '@suite/contracts';
import type { SqlDialect } from '@suite/sql-tools';
import { describe, expect, it } from 'vitest';

import { savedGrantsOf } from '#core/files';
import { agentError } from '#core/mcp-bridge/database/errors';
import { MCP_REFUSED_FUNCTIONS, readStatement } from '#core/mcp-bridge/database/statement';
import { summarize } from '#core/runtime/safety';
import { decide } from '#core/runtime/safety/rules';
import { agent, connection, useBridge, type BridgeFixture } from './harness';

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

const POSTGRES_FUNCTIONS = [
  "SELECT pg_read_file('/etc/passwd')",
  "SELECT * FROM pg_ls_dir('.')",
  "SELECT dblink_exec('dbname=x', 'DROP TABLE t')",
  "SELECT http_get('https://example.com')",
  "SELECT pg_notify('c', 'x')",
  "SELECT lo_import('/etc/passwd')",
  "SELECT query_to_xml('DELETE FROM t RETURNING *', true, true, '')",
  `SELECT "PG_READ_FILE"('x')`,
  "SELECT pg_catalog.pg_read_file('x')",
  "SELECT pg_read_file /* a comment */ ('x')",
  "SELECT ts_stat('SELECT 1')",
];
const MYSQL_FUNCTIONS = ["SELECT LOAD_FILE('/etc/passwd')", "SELECT sys_exec('id')", "SELECT sys_eval('id')"];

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
    for (const sql of [
      "SELECT 'pg_read_file(1)' AS x",
      'SELECT 1 -- pg_read_file(1)',
      'SELECT pg_read_file_count FROM stats',
      'SELECT lower(name) FROM users',
      'SELECT 1;',
      'SELECT 1; -- done',
    ])
      expect(readStatement(sql, 'postgres', 'postgres').sql, sql).toMatch(/^SELECT/);
  });

  it('refuses no statement, or comments only', () => {
    expect(reasonOf(() => readStatement('-- nothing', 'postgres', 'postgres'))).toBe('oneStatement');
    expect(reasonOf(() => readStatement(' ; ', 'postgres', 'postgres'))).toBe('oneStatement');
  });

  it('gives a Postgres-compatible engine Postgres’s list through its dialect', () => {
    expect(MCP_REFUSED_FUNCTIONS['postgres']).toContain('pg_read_file');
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
async function sqlite(
  f: BridgeFixture,
  {
    safeMode = 'off' as const,
    count = 10,
    text = 'x',
  }: { safeMode?: 'off' | 'readOnly'; count?: number; text?: string } = {},
): Promise<{ id: string; file: string }> {
  const file = path.join(f.root, `shop-${Math.random().toString(36).slice(2)}.sqlite`);
  const db = new Database(file);
  db.exec(`
    create table mcp_canary (id integer primary key, note text);
    insert into mcp_canary (note) values ('alive');
    create table users (id integer primary key, email text not null, password text, api_token text);
    insert into users (email, password, api_token) values ('ada@example.com', 'hunter2-secret', 'tok-123456');
    create table many (id integer primary key, body text);
  `);
  const insert = db.prepare('insert into many (body) values (?)');
  for (let i = 0; i < count; i++) insert.run(text);
  db.close();
  await savedGrantsOf(f.core.services).grant('database', [file]);
  const { id } = await f.app.connections.save({
    draft: {
      name: 'shop-local',
      engine: 'sqlite',
      groupId: null,
      color: null,
      environment: 'development',
      safeMode,
      host: null,
      port: null,
      socketPath: null,
      database: null,
      user: null,
      file,
      ssl: { mode: 'disable', caFile: null, certFile: null, keyFile: null },
      ssh: null,
      options: {},
      secretPolicy: {},
    },
  });
  await f.app.mcp.access.set({ connectionId: id, read: true, writes: false });
  return { id, file };
}

const canary = (file: string): unknown[] => {
  const db = new Database(file, { readonly: true });
  try {
    return db.prepare('select note from mcp_canary').all();
  } finally {
    db.close();
  }
};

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
  });

  it('a statement error comes back with its code and no driver secrets', async () => {
    await f.app.mcp.setEnabled({ enabled: true });
    const { id } = await sqlite(f);
    const a = await agent(f);
    await expect(
      a.bridge.bridge.runQuery({ connectionId: id, sql: 'select * from missing' }),
    ).rejects.toMatchObject({ code: 'QUERY_ERROR' });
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
