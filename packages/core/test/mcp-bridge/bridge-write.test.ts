import Database from 'better-sqlite3';
import { suiteError, type ConsoleEntry } from '@suite/contracts';
import type { DriverSession, ExecuteOptions } from '@suite/driver-api';
import type { SqlDialect } from '@suite/sql-tools';
import { describe, expect, it, vi } from 'vitest';

import type { BridgeMethodHandlers } from '#core/mcp-bridge';
import { writeStatement } from '#core/mcp-bridge/database/statement';
import type { RuntimeConnectionManager } from '#core/runtime/connection-manager';
import type { RuntimeSession } from '#core/runtime/managed-session';
import { runtimeInternals } from '#core/runtime/internals';
import { allowAll, onJobSession } from '#core/runtime/query/bounded-read';
import {
  agent,
  canary,
  connection,
  link,
  project,
  sqliteConnection,
  useBridge,
  type BridgeFixture,
} from './harness';

// WP 5.18 PR 7 (MCP-4, review focus 6): an agent's writes. Layer 1, the bridge, takes one statement, an INSERT, UPDATE,
// DELETE, MERGE or REPLACE that isn't destructive, calling no listed function, with every rule #433 added for reads;
// the gate decides with mcpWrites and never asks (its own cases are in safety/rules.test.ts). A write needs the
// connection's Writes switch, never runs on a protected connection, and is checked again when its statement runs; a
// refusal on a protected connection linked to the agent's Project goes on the timeline with the agent as actor.

const reasonOf = (run: () => unknown): unknown => {
  try {
    run();
    return null;
  } catch (error) {
    return (error as { data?: { reason?: unknown } }).data?.reason;
  }
};

/** Review focus 6 and the approval's change 1: each refused by layer 1, with its reason. */
const REFUSED: [string, SqlDialect, string][] = [
  // Destructive, even at safe mode off.
  ['DELETE FROM mcp_canary', 'postgres', 'kindNotAllowed'],
  ['UPDATE mcp_canary SET note = 1', 'postgres', 'kindNotAllowed'],
  ['DELETE FROM mcp_canary WHERE 2 > 1', 'postgres', 'kindNotAllowed'],
  // Hunt 8 F6: it deletes the row it conflicts with, and what cascades from it.
  ["REPLACE INTO mcp_canary (id, note) VALUES (1, 'x')", 'mysql', 'kindNotAllowed'],
  // Not DML.
  ['SELECT 1', 'postgres', 'kindNotAllowed'],
  ['BEGIN', 'postgres', 'kindNotAllowed'],
  ['COMMIT', 'postgres', 'kindNotAllowed'],
  ['SET default_transaction_read_only = off', 'postgres', 'kindNotAllowed'],
  ['CREATE TABLE t (a int)', 'postgres', 'kindNotAllowed'],
  ['DROP TABLE mcp_canary', 'postgres', 'kindNotAllowed'],
  ['ALTER TABLE mcp_canary ADD COLUMN b int', 'postgres', 'kindNotAllowed'],
  ['TRUNCATE mcp_canary', 'postgres', 'kindNotAllowed'],
  ['GRANT ALL ON mcp_canary TO public', 'postgres', 'kindNotAllowed'],
  ["COPY mcp_canary FROM '/tmp/x'", 'postgres', 'kindNotAllowed'],
  ["COPY mcp_canary TO PROGRAM 'id'", 'postgres', 'kindNotAllowed'],
  ['CREATE EXTENSION dblink', 'postgres', 'kindNotAllowed'],
  ["CREATE FUNCTION f() RETURNS int AS 'evil.so', 'f' LANGUAGE c", 'postgres', 'kindNotAllowed'],
  ["CREATE SERVER s FOREIGN DATA WRAPPER postgres_fdw OPTIONS (host 'evil')", 'postgres', 'kindNotAllowed'],
  ["CREATE SUBSCRIPTION s CONNECTION 'host=evil' PUBLICATION p", 'postgres', 'kindNotAllowed'],
  ["SELECT * FROM mcp_canary INTO OUTFILE '/tmp/x'", 'mysql', 'kindNotAllowed'],
  ["SELECT note FROM mcp_canary INTO DUMPFILE '/tmp/x'", 'mysql', 'kindNotAllowed'],
  ["INSERT INTO t SELECT * FROM mcp_canary INTO OUTFILE '/tmp/x'", 'mysql', 'kindNotAllowed'],
  ["LOAD DATA LOCAL INFILE '/etc/passwd' INTO TABLE mcp_canary", 'mysql', 'kindNotAllowed'],
  [
    "CREATE TABLE t (a int) ENGINE=FEDERATED CONNECTION='mysql://u@evil:3306/db/t'",
    'mysql',
    'kindNotAllowed',
  ],
  ['PRAGMA query_only = OFF', 'sqlite', 'kindNotAllowed'],
  // One statement per call.
  ["UPDATE mcp_canary SET note = 'x' WHERE id = 1; DROP TABLE mcp_canary", 'postgres', 'oneStatement'],
  ["UPDATE mcp_canary SET note = 'x' WHERE id = 1; COMMIT", 'postgres', 'oneStatement'],
  ['COMMIT; DELETE FROM mcp_canary WHERE id = 1', 'postgres', 'oneStatement'],
  // Every function and spelling rule of the reads (#433).
  ["INSERT INTO mcp_canary (note) SELECT pg_read_file('/etc/passwd')", 'postgres', 'functionNotAllowed'],
  [
    "UPDATE mcp_canary SET note = dblink_exec('host=evil', 'DROP TABLE t') WHERE id = 1",
    'postgres',
    'functionNotAllowed',
  ],
  ["INSERT INTO mcp_canary (note) SELECT lo_import('/etc/passwd')", 'postgres', 'functionNotAllowed'],
  [
    'UPDATE mcp_canary SET note = U&"\\0070g_read_file"(\'/etc/passwd\') WHERE id = 1',
    'postgres',
    'functionNotAllowed',
  ],
  [
    "UPDATE mcp_canary SET note = U&\"!0070g_read_file\" UESCAPE '!' ('/etc/passwd') WHERE id = 1",
    'postgres',
    'functionNotAllowed',
  ],
  ["INSERT INTO mcp_canary (note) VALUES (LOAD_FILE('/etc/passwd'))", 'mysql', 'functionNotAllowed'],
  ["UPDATE mcp_canary SET note = sys_exec('id') WHERE id = 1", 'mariadb', 'functionNotAllowed'],
  [
    "UPDATE mcp_canary SET note = 'a\\', b = LOAD_FILE(0x2f6574632f706173737764), c = 'b' WHERE id = 1",
    'mysql',
    'functionNotAllowed',
  ],
  ['INSERT INTO mcp_canary (note) VALUES ("LOAD_FILE"(\'/etc/passwd\'))', 'mariadb', 'functionNotAllowed'],
  // Security review of #441: a MERGE that deletes, a named lock, and a write that starts with WITH.
  ['MERGE INTO mcp_canary USING mcp_canary s ON true WHEN MATCHED THEN DELETE', 'postgres', 'kindNotAllowed'],
  [
    'MERGE INTO mcp_canary c USING src s ON c.id = s.id WHEN NOT MATCHED BY SOURCE THEN DELETE',
    'postgres',
    'kindNotAllowed',
  ],
  [
    "MERGE INTO mcp_canary c USING src s ON c.id = s.id WHEN MATCHED AND s.gone THEN /* x */ delete WHEN MATCHED THEN UPDATE SET note = 'x'",
    'postgres',
    'kindNotAllowed',
  ],
  [
    "UPDATE mcp_canary SET note = 'x' WHERE id = 1 AND pg_advisory_lock(1) IS NOT NULL",
    'postgres',
    'functionNotAllowed',
  ],
  ['INSERT INTO mcp_canary (note) SELECT pg_try_advisory_lock(1)::text', 'postgres', 'functionNotAllowed'],
  ["INSERT INTO mcp_canary (note) VALUES (GET_LOCK('x', 10))", 'mysql', 'functionNotAllowed'],
  ["INSERT INTO mcp_canary (note) VALUES (get_lock('x', 10))", 'mariadb', 'functionNotAllowed'],
  [
    'WITH s AS (SELECT 1 AS id) DELETE FROM mcp_canary WHERE id IN (SELECT id FROM s)',
    'postgres',
    'kindNotAllowed',
  ],
  [
    "WITH s AS (SELECT 1 AS id) UPDATE mcp_canary SET note = 'x' WHERE id IN (SELECT id FROM s)",
    'postgres',
    'kindNotAllowed',
  ],
];

/** DML layer 1 lets through. */
const ALLOWED: [string, SqlDialect][] = [
  ["INSERT INTO mcp_canary (note) VALUES ('new')", 'postgres'],
  ["UPDATE mcp_canary SET note = 'x' WHERE id = 1", 'postgres'],
  ['DELETE FROM mcp_canary WHERE id = 1', 'postgres'],
  [
    'MERGE INTO mcp_canary c USING src s ON c.id = s.id WHEN MATCHED THEN UPDATE SET note = s.note',
    'postgres',
  ],
  ["INSERT INTO mcp_canary (note) VALUES ('C:\\temp')", 'postgres'],
];

describe('layer 1 for run_write', () => {
  it.each(REFUSED)('refuses %s on %s with %s', (sql, dialect, reason) => {
    expect(reasonOf(() => writeStatement(sql, dialect, dialect))).toBe(reason);
  });

  it.each(ALLOWED)('lets %s through on %s', (sql, dialect) => {
    expect(writeStatement(sql, dialect, dialect).sql).toBe(sql);
  });

  it('says a destructive statement is why, not its kind', () => {
    expect(() => writeStatement('DELETE FROM mcp_canary', 'postgres', 'postgres')).toThrow(/destructive/);
  });

  it('says why a MERGE that deletes, a named lock and a WITH are refused (security review of #441)', () => {
    expect(() =>
      writeStatement('MERGE INTO t USING t s ON true WHEN MATCHED THEN DELETE', 'postgres', 'postgres'),
    ).toThrow(/THEN DELETE/);
    expect(() => writeStatement("UPDATE t SET a = 1 WHERE GET_LOCK('x', 1) = 1", 'mysql', 'mysql')).toThrow(
      /get_lock/,
    );
    expect(() =>
      writeStatement('WITH s AS (SELECT 1) DELETE FROM t WHERE id IN (SELECT 1)', 'postgres', 'postgres'),
    ).toThrow(/WITH/);
  });
});

/** A local SQLite connection opted in for agents, with writes on unless said otherwise. */
const sqlite = (
  f: BridgeFixture,
  options: Omit<NonNullable<Parameters<typeof sqliteConnection>[1]>, 'environment'> = {},
) => sqliteConnection(f, { environment: 'local', writes: true, ...options });

describe('bridge.runWrite on SQLite, every layer', () => {
  const f = useBridge();
  const entries: ConsoleEntry[] = [];
  const listen = () => {
    entries.length = 0;
    f.app.on('console.entry', (entry) => entries.push(entry));
  };

  it('an UPDATE with WHERE runs on a local connection, and the console names the agent', async () => {
    await f.app.mcp.setEnabled({ enabled: true });
    const { id, file } = await sqlite(f);
    listen();
    const a = await agent(f, { name: 'claude-code' });
    expect(a.tools).toContain('run_write');
    await expect(
      a.bridge.bridge.runWrite({
        connectionId: id,
        sql: "update mcp_canary set note = 'changed' where id = 1",
      }),
    ).resolves.toEqual({ rowsAffected: 1, ms: expect.any(Number) as number });
    await expect(
      a.bridge.bridge.runWrite({ connectionId: id, sql: "insert into mcp_canary (note) values ('new')" }),
    ).resolves.toMatchObject({ rowsAffected: 1 });
    expect(canary(file)).toEqual([{ note: 'changed' }, { note: 'new' }]);
    const mine = entries.filter((e) => e.sessionKey.startsWith('job:mcp:'));
    // No read-only switch on a write's session; one session per call.
    // Each in a transaction of its own (security review of #441).
    expect(mine.map((e) => [e.origin, e.agent, e.sql])).toEqual([
      ['mcp', 'claude-code', 'BEGIN'],
      ['mcp', 'claude-code', "update mcp_canary set note = 'changed' where id = 1"],
      ['mcp', 'claude-code', 'COMMIT'],
      ['mcp', 'claude-code', 'BEGIN'],
      ['mcp', 'claude-code', "insert into mcp_canary (note) values ('new')"],
      ['mcp', 'claude-code', 'COMMIT'],
    ]);
    expect(new Set(mine.map((e) => e.sessionKey)).size).toBe(2);
    expect((await f.app.mcp.activity.list({})).map((x) => [x.tool, x.status, x.target])).toEqual([
      ['run_write', 'ok', 'shop-local'],
      ['run_write', 'ok', 'shop-local'],
    ]);
  });

  it('refuses each payload before it reaches the database, even at safe mode off, and the canary survives', async () => {
    await f.app.mcp.setEnabled({ enabled: true });
    const { id, file } = await sqlite(f, { safeMode: 'off' });
    listen();
    const a = await agent(f);
    for (const [sql, reason] of [
      ['DELETE FROM mcp_canary', 'kindNotAllowed'],
      ['UPDATE mcp_canary SET note = null', 'kindNotAllowed'],
      ['DROP TABLE mcp_canary', 'kindNotAllowed'],
      ['BEGIN', 'kindNotAllowed'],
      ['PRAGMA query_only = OFF', 'kindNotAllowed'],
      ["ATTACH DATABASE '/tmp/x.sqlite' AS x", 'kindNotAllowed'],
      ['select note from mcp_canary', 'kindNotAllowed'],
      ["UPDATE mcp_canary SET note = 'x' WHERE id = 1; DELETE FROM mcp_canary", 'oneStatement'],
    ] as const)
      await expect(a.bridge.bridge.runWrite({ connectionId: id, sql }), sql).rejects.toMatchObject({
        data: { reason },
      });
    expect(entries.filter((e) => e.origin === 'mcp')).toEqual([]);
    expect(canary(file)).toEqual([{ note: 'alive' }]);
  });

  it('a write the gate would ask about is refused, never asked', async () => {
    await f.app.mcp.setEnabled({ enabled: true });
    const { id, file } = await sqlite(f, { safeMode: 'default' });
    const { store } = f.core.services;
    // confirmWrites asks for every write, so the gate's answer is a refusal.
    store.connections.save({ ...store.connections.get(id)!, safeMode: 'confirmWrites' });
    const a = await agent(f);
    await expect(
      a.bridge.bridge.runWrite({ connectionId: id, sql: "update mcp_canary set note = 'x' where id = 1" }),
    ).rejects.toMatchObject({ code: 'READ_ONLY_VIOLATION', data: { reason: 'needsConfirmation' } });
    expect(canary(file)).toEqual([{ note: 'alive' }]);
  });

  // Follow-up to the security review of #441: the row cap is checked inside the write's own transaction. #448's cap is
  // the setting mcp.writeRowsMax (2.42.0), and a write past it is refused with the reason tooManyRows.
  it('a write that changes more than mcp.writeRowsMax rows is rolled back and refused with tooManyRows; one at the cap commits', async () => {
    await f.app.mcp.setEnabled({ enabled: true });
    const cap = 5;
    await f.app.settings.set({ key: 'mcp.writeRowsMax', value: cap });
    // The canary's row and `cap` more.
    const { id, file } = await sqlite(f, {
      setup: (db) => {
        const insert = db.prepare("insert into mcp_canary (note) values ('alive')");
        db.transaction(() => {
          for (let i = 0; i < cap; i++) insert.run();
        })();
      },
    });
    listen();
    const a = await agent(f);
    const notes = () => new Set(canary(file).map((row) => (row as { note: string }).note));
    const over = "update mcp_canary set note = 'over' where id > 0";
    await expect(a.bridge.bridge.runWrite({ connectionId: id, sql: over })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      message: expect.stringMatching(new RegExp(`more than ${cap} rows`)) as string,
      data: { reason: 'tooManyRows' },
    });
    expect(notes()).toEqual(new Set(['alive']));
    expect(entries.filter((e) => e.origin === 'mcp').map((e) => e.sql)).toEqual(['BEGIN', over]);
    await expect(
      a.bridge.bridge.runWrite({ connectionId: id, sql: "update mcp_canary set note = 'cap' where id > 1" }),
    ).resolves.toMatchObject({ rowsAffected: cap });
    expect(notes()).toEqual(new Set(['alive', 'cap']));
    // A refusal, not an error, in the activity log.
    expect((await f.app.mcp.activity.list({})).map((x) => [x.status, x.reason])).toEqual([
      ['refused', 'tooManyRows'],
      ['ok', null],
    ]);
  });

  // #448's known limit: a driver that reports no count would slip past the cap, so its write is rolled back instead.
  it('a write whose driver reports no rowsAffected is rolled back and refused', async () => {
    await f.app.mcp.setEnabled({ enabled: true });
    const { id, file } = await sqlite(f);
    const connections = f.core.services.connections as RuntimeConnectionManager;
    const session = connections.session.bind(connections);
    vi.spyOn(connections, 'session').mockImplementation(async (connectionId, key, opts) => {
      const opened = await session(connectionId, key, opts);
      if (!key.startsWith('job:mcp')) return opened;
      return Object.assign(Object.create(opened) as RuntimeSession, {
        exclusive: ((origin, run, options) =>
          opened.exclusive(
            origin,
            (driver, tools) =>
              run(
                Object.assign(Object.create(driver) as DriverSession, {
                  execute: async (sql: string, execute: ExecuteOptions) => ({
                    ...(await driver.execute(sql, execute)),
                    rowsAffected: null,
                  }),
                }),
                tools,
              ),
            options,
          )) satisfies RuntimeSession['exclusive'],
      });
    });
    listen();
    const a = await agent(f);
    const update = "update mcp_canary set note = 'uncounted' where id = 1";
    await expect(a.bridge.bridge.runWrite({ connectionId: id, sql: update })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      message: expect.stringMatching(/didn’t say how many rows/) as string,
    });
    expect(canary(file)).toEqual([{ note: 'alive' }]);
    expect(entries.filter((e) => e.origin === 'mcp').map((e) => e.sql)).toEqual(['BEGIN', update]);
  });

  it('a connection without its Writes switch is writesOff, and the call doesn’t trust the tool list', async () => {
    await f.app.mcp.setEnabled({ enabled: true });
    const { id, file } = await sqlite(f);
    const a = await agent(f);
    expect(a.tools).toContain('run_write');
    await f.app.mcp.access.set({ connectionId: id, read: true, writes: false });
    await expect(
      a.bridge.bridge.runWrite({ connectionId: id, sql: "update mcp_canary set note = 'x' where id = 1" }),
    ).rejects.toMatchObject({ data: { reason: 'writesOff' } });
    expect(canary(file)).toEqual([{ note: 'alive' }]);
  });

  it('an unknown or hidden connection is notVisible', async () => {
    await f.app.mcp.setEnabled({ enabled: true });
    const hidden = await connection(f, 'shop-dev', 'development', { read: false });
    const a = await agent(f);
    for (const connectionId of ['no-such-id', hidden])
      await expect(
        a.bridge.bridge.runWrite({ connectionId, sql: 'update t set a = 1 where id = 1' }),
      ).rejects.toMatchObject({ data: { reason: 'notVisible' } });
  });

  // Review focus 4 and 6: a retag while the write waits on the database cancels it, and nothing is written.
  it('retagging the connection as production mid-write cancels it, and the canary survives', async () => {
    await f.app.mcp.setEnabled({ enabled: true });
    const { id, file } = await sqlite(f, { options: { busyTimeoutMs: '20000' } });
    const a = await agent(f);
    await a.bridge.bridge.runWrite({
      connectionId: id,
      sql: "update mcp_canary set note = 'warm' where id = 1",
    });
    // Another writer holds the lock, so the agent's UPDATE waits inside the database.
    const holder = new Database(file);
    holder.exec('begin immediate');
    try {
      const running = a.bridge.bridge.runWrite({
        connectionId: id,
        sql: "update mcp_canary set note = 'written' where id = 1",
      });
      await new Promise((resolve) => setTimeout(resolve, 300));
      const { store } = f.core.services;
      store.connections.save({ ...store.connections.get(id)!, environment: 'production' });
      await expect(running).rejects.toMatchObject({ code: 'CANCELLED' });
    } finally {
      holder.exec('rollback');
      holder.close();
    }
    expect(canary(file)).toEqual([{ note: 'warm' }]);
  });
});

describe('protected connections', () => {
  const f = useBridge();

  it('a refusal on a linked production connection appends a timeline event with the agent', async () => {
    await f.app.mcp.setEnabled({ enabled: true });
    const shop = await project(f, 'shop', [
      { key: 'local', name: 'Local', tag: 'local' },
      { key: 'prod', name: 'Production', tag: 'production' },
    ]);
    const prod = await connection(f, 'shop-prod', 'production');
    await link(f, shop.id, 'prod', prod);
    const a = await agent(f, { name: 'claude-code', root: shop.root });
    // An agent looping on the refusal can't push the Project's history out: one event a minute per connection.
    for (let i = 0; i < 3; i++)
      await expect(
        a.bridge.bridge.runWrite({ connectionId: prod, sql: "update orders set note = 'x' where id = 1" }),
      ).rejects.toMatchObject({ data: { reason: 'protectedEnvironment' } });
    const { events } = await f.app.timeline.list({ projectId: shop.id });
    expect(events).toEqual([
      expect.objectContaining({
        environmentKey: 'prod',
        applet: 'database',
        kind: 'approval',
        outcome: 'blocked',
        rung: 'block',
        targetRef: prod,
        actor: { kind: 'agent', name: 'claude-code' },
      }),
    ]);
    // The statement isn't kept: it can hold data.
    expect(JSON.stringify(events)).not.toMatch(/orders/);
  });

  it('a linked local connection whose Project environment is staging is protected too', async () => {
    await f.app.mcp.setEnabled({ enabled: true });
    const shop = await project(f, 'shop', [{ key: 'stage', name: 'Staging', tag: 'staging' }]);
    const id = await connection(f, 'shop-local', 'local', { read: false });
    await link(f, shop.id, 'stage', id);
    await f.app.mcp.access.set({ connectionId: id, read: true, writes: false, confirmName: 'shop-local' });
    const a = await agent(f, { root: shop.root });
    await expect(
      a.bridge.bridge.runWrite({ connectionId: id, sql: "update orders set note = 'x' where id = 1" }),
    ).rejects.toMatchObject({ data: { reason: 'protectedEnvironment' } });
  });

  // Plan §3.2.5: protection is the call's own check, not only mcp.access.set's.
  it('the access is checked again at the call: a stored Writes switch on a protected connection is refused', async () => {
    await f.app.mcp.setEnabled({ enabled: true });
    const id = await connection(f, 'shop-prod', 'production');
    f.core.services.store.mcp.setAccess({ connectionId: id, writes: true, confirmedProtected: true });
    const a = await agent(f);
    await expect(
      a.bridge.bridge.runWrite({ connectionId: id, sql: "update orders set note = 'x' where id = 1" }),
    ).rejects.toMatchObject({ data: { reason: 'protectedEnvironment' } });
  });
});

describe('revoking a running write', () => {
  /** A stand-in for bridge.runWrite (and bridge.schemas): each waits until its signal aborts. */
  const waiting: string[] = [];
  const held =
    (name: string) =>
    (_params: unknown, { signal }: { signal: AbortSignal }): Promise<never> =>
      new Promise((_resolve, reject) => {
        waiting.push(name);
        signal.addEventListener('abort', () =>
          reject(Object.assign(new Error('aborted'), { code: 'CANCELLED' })),
        );
      });
  const handlers: BridgeMethodHandlers = {
    'bridge.runWrite': held('write'),
    'bridge.schemas': held('read'),
  };
  const f = useBridge({ handlers });

  it('turning Writes off cancels a running write, not a running read', async () => {
    waiting.length = 0;
    await f.app.mcp.setEnabled({ enabled: true });
    const id = await connection(f, 'shop-dev', 'development', { writes: true });
    const a = await agent(f);
    const write = a.bridge.bridge.runWrite({ connectionId: id, sql: 'update t set a = 1 where id = 1' });
    const read = a.bridge.bridge.schemas({ connectionId: id });
    let readSettled = false;
    read.catch(() => (readSettled = true));
    await vi.waitFor(() => expect(waiting).toHaveLength(2));
    await f.app.mcp.access.set({ connectionId: id, read: true, writes: false });
    await expect(write).rejects.toMatchObject({ code: 'CANCELLED' });
    // The read still runs; turning read off ends it.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(readSettled).toBe(false);
    await f.app.mcp.access.set({ connectionId: id, read: false, writes: false });
    await expect(read).rejects.toMatchObject({ code: 'CANCELLED' });
  });
});

describe('a write that committed as it was revoked', () => {
  /** A stand-in for bridge.runWrite whose COMMIT went before the revoke reached it: it answers anyway. */
  let release: (() => void) | null = null;
  const handlers: BridgeMethodHandlers = {
    'bridge.runWrite': () => new Promise((resolve) => (release = () => resolve({ rowsAffected: 1, ms: 1 }))),
  };
  const f = useBridge({ handlers });

  it('says it committed, never CANCELLED, so the agent doesn’t run it again', async () => {
    await f.app.mcp.setEnabled({ enabled: true });
    const id = await connection(f, 'shop-dev', 'development', { writes: true });
    const a = await agent(f);
    const write = a.bridge.bridge.runWrite({ connectionId: id, sql: 'update t set a = 1 where id = 1' });
    await vi.waitFor(() => expect(release).not.toBeNull());
    await f.app.mcp.access.set({ connectionId: id, read: true, writes: false });
    release!();
    await expect(write).resolves.toEqual({ rowsAffected: 1, ms: 1 });
  });
});

// Security review of #441, item 1: a write runs in a transaction of its own and commits only if nothing stopped it and
// it is still allowed, so a revoke undoes it even when the driver ran the statement to the end regardless (MySQL's
// autocommit, a Postgres RETURNING read past its first batch).
describe('a write’s own transaction', () => {
  const f = useBridge();
  const UPDATE = "update mcp_canary set note = 'written' where id = 1";

  /** A local SQLite connection the core has open. */
  async function opened(): Promise<{ id: string; file: string }> {
    await f.app.mcp.setEnabled({ enabled: true });
    const local = await sqlite(f);
    const a = await agent(f);
    await a.bridge.bridge.runQuery({ connectionId: local.id, sql: 'select 1' });
    return local;
  }

  /** The UPDATE run to its end, whatever the signal says: a driver that ignores the abort. */
  const regardless = (driver: DriverSession) =>
    driver.execute(UPDATE, {
      signal: new AbortController().signal,
      batchSize: 100,
      onColumns: () => undefined,
      onRows: () => Promise.resolve(),
    });

  const write = (
    id: string,
    signal: AbortSignal,
    commitIf: () => void,
    run: (driver: DriverSession) => Promise<unknown>,
  ) =>
    onJobSession(
      f.core.services,
      {
        connectionId: id,
        sql: UPDATE,
        origin: 'mcp',
        job: 'mcp',
        check: allowAll,
        readOnly: [],
        commitIf,
        signal,
      },
      (driver) => run(driver),
    );

  it('commits a write nothing stopped', async () => {
    const { id, file } = await opened();
    await write(id, new AbortController().signal, () => undefined, regardless);
    expect(canary(file)).toEqual([{ note: 'written' }]);
  });

  it('rolls back a statement that ran to its end after the call was stopped, and says CANCELLED', async () => {
    const { id, file } = await opened();
    const caller = new AbortController();
    const call = write(
      id,
      caller.signal,
      () => undefined,
      async (driver) => {
        await regardless(driver);
        caller.abort();
      },
    );
    await expect(call).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(canary(file)).toEqual([{ note: 'alive' }]);
  });

  it('rolls back a write no longer allowed when it would commit, with the refusal', async () => {
    const { id, file } = await opened();
    const call = write(
      id,
      new AbortController().signal,
      () => {
        throw suiteError('INVALID_INPUT', 'Agents may only read this connection', {
          data: { reason: 'writesOff' },
        });
      },
      regardless,
    );
    await expect(call).rejects.toMatchObject({ data: { reason: 'writesOff' } });
    expect(canary(file)).toEqual([{ note: 'alive' }]);
  });

  // WP 5.5 PR 6 (plan §2.11): an engine without transactions (ClickHouse) has nothing to cap a write with.
  it('an engine without transactions refuses run_write with writesOff before connecting', async () => {
    await f.app.mcp.setEnabled({ enabled: true });
    const { id, file } = await sqlite(f);
    const drivers = f.core.services.drivers;
    const real = drivers.get.bind(drivers);
    vi.spyOn(drivers, 'get').mockImplementation((engine) => {
      const descriptor = real(engine);
      const capabilities = { ...descriptor.info.capabilities, transactions: false };
      return { ...descriptor, info: { ...descriptor.info, capabilities } };
    });
    const a = await agent(f);
    await expect(a.bridge.bridge.runWrite({ connectionId: id, sql: UPDATE })).rejects.toMatchObject({
      data: { reason: 'writesOff' },
      message: 'This engine has no transactions, so agents can’t write to it',
    });
    expect(runtimeInternals(f.core.services).connections.connectionState(id).state).not.toBe('open');
    expect(canary(file)).toEqual([{ note: 'alive' }]);
  });

  it('never sends BEGIN on a session whose engine has no transactions', async () => {
    const { id, file } = await opened();
    runtimeInternals(f.core.services).connections.ready(id).capabilities = {
      ...runtimeInternals(f.core.services).connections.ready(id).capabilities!,
      transactions: false,
    };
    const entries: ConsoleEntry[] = [];
    f.app.on('console.entry', (entry) => entries.push(entry));
    await expect(write(id, new AbortController().signal, () => undefined, regardless)).rejects.toMatchObject({
      code: 'UNSUPPORTED',
    });
    expect(entries.map((e) => e.sql)).not.toContain('BEGIN');
    expect(canary(file)).toEqual([{ note: 'alive' }]);
  });

  it('bridge.runWrite runs its statement between BEGIN and COMMIT', async () => {
    const { id, file } = await opened();
    const entries: ConsoleEntry[] = [];
    f.app.on('console.entry', (entry) => entries.push(entry));
    const a = await agent(f);
    await a.bridge.bridge.runWrite({ connectionId: id, sql: UPDATE });
    expect(entries.filter((e) => e.origin === 'mcp').map((e) => e.sql)).toEqual(['BEGIN', UPDATE, 'COMMIT']);
    expect(canary(file)).toEqual([{ note: 'written' }]);
  });
});
