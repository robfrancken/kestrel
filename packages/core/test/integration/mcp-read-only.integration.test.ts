import type { CellValue, ConnectionConfig } from '@suite/contracts';
import { mariadbDescriptor, mysqlDescriptor } from '@suite/driver-mysql';
import { postgresDescriptor } from '@suite/driver-postgres';
import { afterEach, describe, expect, it } from 'vitest';

import { silentLogger } from '#core/index';
import { runQuery } from '#core/mcp-bridge/database/read';
import type { BridgeCallContext } from '#core/mcp-bridge/handlers';
import { allowAll, boundedRead, onJobSession } from '#core/runtime/query/bounded-read';
import { readOnlyStatements } from '#core/runtime/session-read-only';
import { createDriverRegistry } from '#core/server/drivers';
import type { CoreServices } from '#core/services';
import { liveDatabase, server, superuserPassword, type Engine } from './live';

// WP 5.18 PR 3, review focus 1 (plan §3.2.3): the injected-COMMIT regression on the Docker Postgres, MySQL and
// MariaDB. With layers 1 and 2 bypassed (boundedRead with `allowAll`), the session and the driver alone stop the
// payloads: one statement per protocol call, and a session read-only for its whole life, so a COMMIT changes nothing,
// and a READ WRITE sent in one call dies with that call's session. The function payloads then show what the test
// login can do inside a read-only session, which is why layer 1 lists them. Through bridge.runQuery, with every
// layer, each payload is refused and the canary keeps its row.

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

const READ_WRITE: Record<Engine, string> = {
  postgres: 'SET SESSION CHARACTERISTICS AS TRANSACTION READ WRITE',
  mysql: 'SET SESSION TRANSACTION READ WRITE',
  mariadb: 'SET SESSION TRANSACTION READ WRITE',
};

/** Security review of #433, item 1: names Postgres reads with their Unicode escapes resolved. */
const UNICODE_NAMES = [
  `SELECT U&"\\0070g_read_file"('/etc/passwd')`,
  `SELECT u&"\\0064blink_exec"('host=evil','DELETE FROM mcp_canary')`,
  `SELECT U&"!0070g_read_file" UESCAPE '!' ('/etc/passwd')`,
];

/** Item 2: LOAD_FILE hidden from a tokenizer that assumes MySQL's default sql_mode. */
const SQL_MODE_PAYLOADS = [
  "SELECT 'a\\', LOAD_FILE(0x2f6574632f706173737764), 'b'",
  `SELECT "LOAD_FILE"('/etc/passwd')`,
];

const FUNCTIONS: Record<Engine, string[]> = {
  postgres: [
    "SELECT pg_read_file('/etc/passwd')",
    "SELECT * FROM pg_ls_dir('.')",
    "SELECT dblink_exec('dbname=x', 'DROP TABLE mcp_canary')",
    "SELECT http_get('https://example.com')",
    "SELECT pg_notify('c', 'x')",
    "SELECT lo_import('/etc/passwd')",
    "SELECT query_to_xml('DELETE FROM mcp_canary RETURNING *', true, true, '')",
    `SELECT "PG_READ_FILE"('x')`,
    "SELECT pg_catalog.pg_read_file('x')",
    ...UNICODE_NAMES,
  ],
  mysql: ["SELECT LOAD_FILE('/etc/passwd')", "SELECT sys_exec('id')", ...SQL_MODE_PAYLOADS],
  mariadb: ["SELECT LOAD_FILE('/etc/passwd')", "SELECT sys_exec('id')", ...SQL_MODE_PAYLOADS],
};

const opts = (rows: CellValue[][] = []) => ({
  origin: 'editor' as const,
  signal: new AbortController().signal,
  batchSize: 100,
  onColumns: () => undefined,
  onRows: (batch: CellValue[][]) => {
    rows.push(...batch);
    return Promise.resolve();
  },
});

async function setup(service: string) {
  const target = server(service);
  const live = await liveDatabase(target);
  cleanups.push(live.cleanup);
  const services = {
    store: live.store,
    events: live.events,
    logger: silentLogger,
    drivers: createDriverRegistry([postgresDescriptor, mysqlDescriptor, mariadbDescriptor]),
    ...live.runtime,
  } as unknown as CoreServices;
  const tab = await live.internals.connections.session('db', 'tab:setup');
  await tab.execute('CREATE TABLE mcp_canary (id integer primary key, note varchar(20))', opts());
  await tab.execute("INSERT INTO mcp_canary (id, note) VALUES (1, 'alive')", opts());
  const canary = async (): Promise<CellValue[][]> => {
    const rows: CellValue[][] = [];
    await tab.execute('SELECT note FROM mcp_canary', opts(rows));
    return rows;
  };
  /** One read through boundedRead with layers 1 and 2 bypassed, after `before` in the same slot. */
  const bypassed = (sql: string, before: readonly string[] = []) =>
    boundedRead(services, {
      connectionId: 'db',
      sql,
      origin: 'mcp',
      job: 'mcp',
      check: allowAll,
      readOnly: [...readOnlyStatements(target.engine)!(true, false)!, ...before],
      maxRows: 10,
      cell: (value: CellValue) => value,
      signal: new AbortController().signal,
    });
  return { target, live, services, canary, bypassed };
}

describe.each(['pg14', 'mysql80', 'mariadb118'])('the injected COMMIT on %s', (service) => {
  it('with layers 1 and 2 bypassed, the session and the driver stop each payload', async () => {
    const { target, live, canary, bypassed } = await setup(service);
    await expect(bypassed('COMMIT; DROP TABLE mcp_canary')).rejects.toMatchObject({});
    await expect(bypassed('SELECT 1; COMMIT; DROP TABLE mcp_canary')).rejects.toMatchObject({});

    // COMMIT, then DELETE, in one read-only session: the COMMIT changes nothing.
    const session = await live.internals.connections.session('db', 'job:mcp:same');
    await expect(
      session.exclusive('mcp', async (_driver, tools) => {
        for (const sql of readOnlyStatements(target.engine)!(true, false)!)
          await tools.exec(sql, opts().signal);
        await tools.exec('COMMIT', opts().signal);
        await tools.exec('DELETE FROM mcp_canary', opts().signal);
      }),
    ).rejects.toMatchObject({});
    await live.internals.connections.closeSession('db', 'job:mcp:same', 'rollback');

    // READ WRITE in one call dies with its session; the next call reads in a new read-only one.
    await bypassed(READ_WRITE[target.engine]);
    await expect(bypassed('DELETE FROM mcp_canary')).rejects.toMatchObject({});
    expect(await canary()).toEqual([['alive']]);
  });

  it('with layer 1 bypassed, records what the test login can do with the listed functions', async () => {
    const { target, canary, bypassed } = await setup(service);
    const outcome: Record<string, string> = {};
    for (const sql of FUNCTIONS[target.engine])
      outcome[sql] = await bypassed(sql).then(
        () => 'ran',
        (error: { code?: string }) => error.code ?? 'error',
      );
    // A Postgres superuser reads a server file inside a read-only session, under any spelling of the name: layer 1's
    // list, and its refusal of escaped names, are the guard.
    if (target.engine === 'postgres')
      for (const sql of ["SELECT pg_read_file('/etc/passwd')", UNICODE_NAMES[0]!, UNICODE_NAMES[2]!])
        expect(outcome[sql], sql).toBe('ran');
    expect(Object.keys(outcome)).toHaveLength(FUNCTIONS[target.engine].length);
    expect(await canary()).toEqual([['alive']]);
  });

  it('through bridge.runQuery, every layer refuses each payload, and errors carry no password', async () => {
    const { target, live, services, canary } = await setup(service);
    const config = live.store.connections.get('db') as ConnectionConfig;
    const context: BridgeCallContext = {
      services,
      // The agent as the bridge hands it over: its own origin, no window, and what it proved.
      client: {
        origin: { id: 'mcp:integration', windowId: null },
        info: { name: 'claude-code', version: null, project: null, connectedAt: new Date().toISOString() },
      },
      signal: new AbortController().signal,
      connection: {
        config,
        access: {
          connectionId: 'db',
          writes: false,
          confirmedProtected: false,
          updatedAt: new Date().toISOString(),
        },
        protected: false,
        environment: { tag: config.environment, key: null, name: null },
      },
      target: () => undefined,
    };
    const call = async (sql: string) => runQuery({ connectionId: 'db', sql }, context);
    for (const sql of [
      'SELECT 1; COMMIT; DROP TABLE mcp_canary',
      'COMMIT; BEGIN READ WRITE; DELETE FROM mcp_canary',
      READ_WRITE[target.engine],
      'COMMIT',
      'DELETE FROM mcp_canary',
      ...(target.engine === 'postgres'
        ? [
            'SET default_transaction_read_only = off',
            "SELECT set_config('default_transaction_read_only','off',false)",
            'SELECT $$;$$; COMMIT; DROP TABLE mcp_canary',
          ]
        : []),
      ...FUNCTIONS[target.engine],
    ])
      await expect(call(sql), sql).rejects.toMatchObject({
        data: { reason: expect.stringMatching(/^(oneStatement|readsOnly|functionNotAllowed)$/) as string },
      });
    await expect(call('SELECT note FROM mcp_canary')).resolves.toMatchObject({ rows: [['alive']] });
    const failed = await call('SELECT * FROM no_such_table').catch((error: Error) => error);
    expect(JSON.stringify(failed)).not.toContain(superuserPassword(target));
    expect(await canary()).toEqual([['alive']]);
  });
});

// Security review of #433, item 2: the server's sql_mode decides where a string ends and what "…" is. Under
// NO_BACKSLASH_ESCAPES and ANSI_QUOTES each payload calls LOAD_FILE; layer 1 refuses both whatever the mode.
describe.each(['mysql80', 'mariadb118'])('sql_mode on %s', (service) => {
  it.each(['NO_BACKSLASH_ESCAPES', 'ANSI_QUOTES'])('under %s a payload reaches LOAD_FILE', async (mode) => {
    const { bypassed } = await setup(service);
    const sql = mode === 'ANSI_QUOTES' ? SQL_MODE_PAYLOADS[1]! : SQL_MODE_PAYLOADS[0]!;
    await expect(bypassed(sql)).rejects.toMatchObject({});
    await expect(bypassed(sql, [`SET SESSION sql_mode = '${mode}'`])).resolves.toMatchObject({
      rows: [expect.any(Array)],
    });
  });
});

// Security review of #441, item 1: a write stopped while it runs is rolled back, though the driver runs it to its end:
// MySQL's UPDATE commits at once under autocommit, and a Postgres UPDATE … RETURNING of more than one batch commits when
// its cursor closes. In a transaction of its own that commits only if nothing stopped it, neither leaves a row changed.
describe.each(['pg14', 'mysql80', 'mariadb118'])('a write stopped while it runs on %s', (service) => {
  it('is rolled back, and the call says CANCELLED', async () => {
    const { target, live, services, canary } = await setup(service);
    const tab = await live.internals.connections.session('db', 'tab:setup');
    await tab.execute(
      `INSERT INTO mcp_canary (id, note) SELECT n, 'alive' FROM (${Array.from({ length: 150 }, (_, i) => `SELECT ${i + 2} AS n`).join(' UNION ALL ')}) AS s`,
      opts(),
    );
    const sql =
      target.engine === 'postgres'
        ? "UPDATE mcp_canary SET note = 'written' WHERE id > 0 RETURNING id"
        : "UPDATE mcp_canary SET note = 'written' WHERE id > 0";
    const caller = new AbortController();
    const write = onJobSession(
      services,
      {
        connectionId: 'db',
        sql,
        origin: 'mcp',
        job: 'mcp',
        check: allowAll,
        readOnly: [],
        commitIf: () => undefined,
        signal: caller.signal,
      },
      async (driver, _tools, stop) => {
        // The revoke comes with the first batch of returned rows, or once the statement ended.
        await driver
          .execute(sql, {
            signal: stop.signal,
            batchSize: 100,
            onColumns: () => undefined,
            onRows: () => (caller.abort(), Promise.resolve()),
          })
          .catch(() => undefined);
        caller.abort();
      },
    );
    await expect(write).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(new Set((await canary()).map(([note]) => note))).toEqual(new Set(['alive']));
  });
});
