import type { CellValue, ConnectionConfig } from '@suite/contracts';
import { mariadbDescriptor, mysqlDescriptor } from '@suite/driver-mysql';
import { postgresDescriptor } from '@suite/driver-postgres';
import { afterEach, describe, expect, it } from 'vitest';

import { silentLogger } from '#core/index';
import { runQuery } from '#core/mcp-bridge/database/read';
import type { BridgeCallContext } from '#core/mcp-bridge/handlers';
import { allowAll, boundedRead } from '#core/runtime/query/bounded-read';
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
  ],
  mysql: ["SELECT LOAD_FILE('/etc/passwd')", "SELECT sys_exec('id')"],
  mariadb: ["SELECT LOAD_FILE('/etc/passwd')", "SELECT sys_exec('id')"],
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
  /** One read through boundedRead with layers 1 and 2 bypassed. */
  const bypassed = (sql: string) =>
    boundedRead(services, {
      connectionId: 'db',
      sql,
      origin: 'mcp',
      job: 'mcp',
      check: allowAll,
      readOnly: readOnlyStatements(target.engine)!(true, false)!,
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
    // A Postgres superuser reads a server file inside a read-only session: layer 1's list is the guard.
    if (target.engine === 'postgres') expect(outcome["SELECT pg_read_file('/etc/passwd')"]).toBe('ran');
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
      } as BridgeCallContext['client'],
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
