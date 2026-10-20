import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';

import type { BackupOptions, EventPayload, PromptRequest, RestoreOptions } from '@suite/contracts';
import { mariadbDescriptor, mysqlDescriptor } from '@suite/driver-mysql';
import { postgresDescriptor } from '@suite/driver-postgres';
import { afterEach, describe, expect, it, type TestContext } from 'vitest';

import { createMemoryStore, silentLogger } from '#core/index';
import { createJobManager } from '#core/jobs';
import { savedGrantsOf } from '#core/files';
import { createRuntime } from '#core/runtime';
import { runtimeInternals } from '#core/runtime/internals';
import { createDriverRegistry } from '#core/server/drivers';
import type { CoreServices, EventBus } from '#core/services';
import { startBackup } from '#core/transfer/backup';
import { startRestore } from '#core/transfer/restore';
import { parseVersion, serverMajor } from '#core/transfer/tools/detect';
import { toolTempDir } from '#core/transfer/tools/job';
import { runTool } from '#core/transfer/tools/run';
import { withMysqlOptionFile } from '#core/transfer/tools/secrets';
import { toolStatuses } from '#core/transfer/tools/status';
import { connectionConfig, fakeMain, recordingEvents, windowA } from '../runtime/fakes';
import { server, type Server } from './live';
import { liveTransfer } from './transfer-live';

// Backup → restore into a new database gives identical row counts and structure (WP 2.5 acceptance criterion 5), on
// Postgres, MySQL and MariaDB with the engines' own tools, and through the two-hop SSH tunnel to pg-private. Each case skips
// when the tools aren't installed (or are too old for the server); CI's Linux image has them.

const BACKUP: BackupOptions = {
  format: 'plain',
  schemaOnly: false,
  dataOnly: false,
  includeTables: [],
  excludeTables: [],
  noOwner: true,
  noPrivileges: true,
  singleTransaction: true,
  routines: true,
  triggers: true,
  events: false,
  extraArgs: [],
};
const RESTORE: RestoreOptions = { clean: false, createDatabase: true, stopOnError: true, extraArgs: [] };

/**
 * SUITE_TOOL_PATHS (JSON, tool name → path) points the cases at particular tools, e.g. ones that match the servers'
 * versions when the machine's own don't.
 */
const toolPathsFromEnv = (): Record<string, string> =>
  JSON.parse(process.env['SUITE_TOOL_PATHS'] ?? '{}') as Record<string, string>;

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup().catch(() => undefined);
});

/** Skips the test unless each tool in `needed` was found and suits the server. */
function skipUnlessUsable(
  ctx: TestContext,
  tools: Awaited<ReturnType<typeof toolStatuses>>,
  needed: string[],
): void {
  const unusable = tools.filter(
    (s) => needed.includes(s.name) && (s.path === null || s.compatible === false),
  );
  if (unusable.length > 0) ctx.skip(`tools unavailable: ${unusable.map((s) => s.note ?? s.name).join('; ')}`);
}

/** The one of `names` a job would run, as chooseTool picks it: the first found that suits the server. */
function chosen(tools: Awaited<ReturnType<typeof toolStatuses>>, names: string[]): string {
  const usable = (name: string) =>
    tools.some((s) => s.name === name && s.path !== null && s.compatible !== false);
  return names.find(usable) ?? names[0]!;
}

/** Execute options for setup statements, whose rows nobody reads. */
const setupRun = () => ({
  origin: 'editor' as const,
  signal: new AbortController().signal,
  batchSize: 10,
  onColumns: () => undefined,
  onRows: () => Promise.resolve(),
});

type Finished = EventPayload<'job.finished'>;

async function waitFinished(events: ReturnType<typeof recordingEvents>, jobId: string): Promise<Finished> {
  for (const start = Date.now(); Date.now() - start < 600_000; await new Promise((r) => setTimeout(r, 50))) {
    const found = events
      .of('job.finished')
      .map((e) => e.payload as Finished)
      .find((p) => p.jobId === jobId);
    if (found) return found;
  }
  throw new Error(`Job ${jobId} did not finish`);
}

/** Row counts and column structure of every table in the connection's current database. */
async function snapshot(services: CoreServices, connectionId: string, engine: Server['engine']) {
  const session = await runtimeInternals(services).connections.session(connectionId, 'tab:compare');
  const rows = async (sql: string): Promise<unknown[][]> => {
    const out: unknown[][] = [];
    await session.execute(sql, {
      origin: 'editor',
      signal: new AbortController().signal,
      batchSize: 1000,
      onColumns: () => undefined,
      onRows: (batch) => {
        out.push(...batch);
        return Promise.resolve();
      },
    });
    return out;
  };
  const schema = engine === 'postgres' ? `'public'` : 'DATABASE()';
  const columns = await rows(
    `SELECT table_name, column_name, data_type, is_nullable FROM information_schema.columns
     WHERE table_schema = ${schema} ORDER BY table_name, ordinal_position`,
  );
  const tables = [...new Set(columns.map((c) => String(c[0])))];
  const counts: Record<string, unknown> = {};
  for (const table of tables) {
    const quoted = engine === 'postgres' ? `"${table}"` : `\`${table}\``;
    counts[table] = (await rows(`SELECT COUNT(*) FROM ${quoted}`))[0]?.[0];
  }
  return { columns, counts };
}

/** MySQL's and MariaDB's tables; each raises its own recursion limit first. */
const MYSQL_TABLES = [
  'CREATE TABLE customers (id int PRIMARY KEY, name varchar(100) NOT NULL, joined date)',
  'CREATE TABLE orders (id bigint AUTO_INCREMENT PRIMARY KEY, customer int, total decimal(10,2), FOREIGN KEY (customer) REFERENCES customers(id))',
  `INSERT INTO customers WITH RECURSIVE g(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM g WHERE n < 500) SELECT n, CONCAT('Customer ', n), DATE_ADD('2026-01-01', INTERVAL n DAY) FROM g`,
  `INSERT INTO orders (customer, total) WITH RECURSIVE g(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM g WHERE n < 2000) SELECT (n % 500) + 1, n * 1.25 FROM g`,
  'CREATE VIEW big_orders AS SELECT * FROM orders WHERE total > 100',
];

const SETUP: Record<Server['engine'], string[]> = {
  postgres: [
    'CREATE TABLE customers (id integer PRIMARY KEY, name text NOT NULL, joined date)',
    'CREATE TABLE orders (id bigserial PRIMARY KEY, customer integer REFERENCES customers(id), total numeric(10,2))',
    `INSERT INTO customers SELECT g, 'Customer ' || g, DATE '2026-01-01' + g FROM generate_series(1, 500) g`,
    'INSERT INTO orders (customer, total) SELECT (g % 500) + 1, g * 1.25 FROM generate_series(1, 2000) g',
    'CREATE VIEW big_orders AS SELECT * FROM orders WHERE total > 100',
  ],
  mysql: ['SET SESSION cte_max_recursion_depth = 10000', ...MYSQL_TABLES],
  mariadb: ['SET SESSION max_recursive_iterations = 10000', ...MYSQL_TABLES],
};

/** MySQL 9 (test/env), for tool versions that need a server at least as new. */
const mysql9: Server = { label: 'mysql9', engine: 'mysql', port: 33090 };

// On mariadb118 the job runs MariaDB's tools when they are installed, else MySQL 8's: point SUITE_TOOL_PATHS at
// Homebrew's mysql-client@8.4 to cover its mysqldump, which needs --column-statistics=0 there (ROB-111).
describe.each([server('pg14'), server('mysql80'), mysql9, server('mariadb118')])(
  'backup → restore on $label',
  (target) => {
    const formats: BackupOptions['format'][] = target.engine === 'postgres' ? ['plain', 'custom'] : ['plain'];
    for (const format of formats)
      it(`restores a ${format} backup into a new database with the same rows and structure`, async (ctx) => {
        const t = await liveTransfer(target);
        cleanups.push(t.cleanup);
        t.store.settings.set('transfer.toolPaths', toolPathsFromEnv());
        const tools = await toolStatuses(t.services, 'db', { windowId: null });
        const needed =
          target.engine === 'postgres'
            ? ['pg_dump', format === 'custom' ? 'pg_restore' : 'psql']
            : target.engine === 'mariadb'
              ? [chosen(tools, ['mariadb-dump', 'mysqldump']), chosen(tools, ['mariadb', 'mysql'])]
              : ['mysqldump', 'mysql'];
        skipUnlessUsable(ctx, tools, needed);
        // Tools newer than the server can emit what it doesn't know. Postgres 17's send SET transaction_timeout: a plain
        // restore steps over that one statement, a custom one (pg_restore fails on any error) needs tools of the
        // server's version. MySQL 9.x's mysqldump reads INFORMATION_SCHEMA.LIBRARIES, which 8.x lacks.
        const toolMajor = parseVersion(tools.find((s) => s.name === needed[0])?.version ?? '').major;
        const server = serverMajor(
          target.engine,
          t.services.connections.info('db')?.serverVersionNumber ?? null,
        );
        const newerTools = toolMajor !== null && server !== null && toolMajor > server;
        if (newerTools && (format === 'custom' || target.engine !== 'postgres'))
          ctx.skip(`${needed[0]} ${toolMajor} is newer than the server (${server})`);

        await t.sql(...SETUP[target.engine]);
        const file = path.join(t.dir, `backup.${format === 'custom' ? 'dump' : 'sql'}`);
        const backup = await startBackup(
          t.services,
          { connectionId: 'db', database: t.database, filePath: file, options: { ...BACKUP, format } },
          windowA,
        );
        expect(await t.finished(backup.jobId, 600_000)).toMatchObject({
          status: 'ok',
          error: null,
          outputPath: file,
        });

        const restoredName = `${t.database}_r`;
        cleanups.push(() =>
          t.sql(
            target.engine === 'postgres'
              ? `DROP DATABASE IF EXISTS "${restoredName}" WITH (FORCE)`
              : `DROP DATABASE IF EXISTS \`${restoredName}\``,
          ),
        );
        const restore = await startRestore(
          t.services,
          {
            connectionId: 'db',
            database: restoredName,
            filePath: file,
            options: { ...RESTORE, stopOnError: !newerTools },
          },
          windowA,
        );
        if (!('jobId' in restore)) throw new Error('expected a job (safe mode is off)');
        expect(await t.finished(restore.jobId, 600_000)).toMatchObject({ status: 'ok', error: null });

        const db = t.store.connections.get('db')!;
        t.store.connections.save({ ...db, id: 'restored', name: 'restored', database: restoredName });
        t.store.secrets.copy('db', 'restored');
        await t.services.connections.open('restored', windowA);
        cleanups.push(() => t.services.connections.close('restored', windowA));
        const before = await snapshot(t.services, 'db', target.engine);
        const after = await snapshot(t.services, 'restored', target.engine);
        expect(before.counts).toMatchObject({ customers: 500, orders: 2000 });
        expect(after).toEqual(before);
      });
  },
);

// A database and a table named like options, as a hostile or compromised server could name them, are dumped as
// names. Read as an option, `--result-file=…` makes mysqldump write a file the user never chose; read as connection
// settings, its `=` makes pg_dump fail (or connect elsewhere).
describe.each([server('pg14'), server('mysql80')])(
  'backup of a database named like an option on $label',
  (target) => {
    it('dumps that database and table and writes no other file', async (ctx) => {
      const t = await liveTransfer(target);
      cleanups.push(t.cleanup);
      t.store.settings.set('transfer.toolPaths', toolPathsFromEnv());
      skipUnlessUsable(ctx, await toolStatuses(t.services, 'db', { windowId: null }), [
        target.engine === 'postgres' ? 'pg_dump' : 'mysqldump',
      ]);

      // Relative, so the name fits the servers' 63-character limit: a tool would write it in the working directory.
      const stray = `suite-stray-${Date.now().toString(36)}.sql`;
      cleanups.push(() => Promise.resolve(rmSync(stray, { force: true })));
      const name = `--result-file=${stray}`;
      const marker = `marker-${Date.now().toString(36)}`;
      if (target.engine === 'postgres') {
        await t.sql(`CREATE DATABASE "${name}"`);
        cleanups.push(() => t.sql(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`));
        const db = t.store.connections.get('db')!;
        t.store.connections.save({ ...db, id: 'named', name: 'named', database: name });
        t.store.secrets.copy('db', 'named');
        await t.services.connections.open('named', windowA);
        cleanups.push(() => t.services.connections.close('named', windowA));
        const session = await runtimeInternals(t.services).connections.session('named', 'tab:setup');
        for (const sql of ['CREATE TABLE "-e" (s text)', `INSERT INTO "-e" VALUES ('${marker}')`])
          await session.execute(sql, setupRun());
      } else {
        await t.sql(
          `CREATE DATABASE \`${name}\``,
          `CREATE TABLE \`${name}\`.\`-e\` (s varchar(40))`,
          `INSERT INTO \`${name}\`.\`-e\` VALUES ('${marker}')`,
        );
        cleanups.push(() => t.sql(`DROP DATABASE IF EXISTS \`${name}\``));
      }

      const file = path.join(t.dir, 'named.sql');
      const backup = await startBackup(
        t.services,
        { connectionId: 'db', database: name, filePath: file, options: { ...BACKUP, includeTables: ['-e'] } },
        windowA,
      );
      expect(await t.finished(backup.jobId, 600_000)).toMatchObject({
        status: 'ok',
        error: null,
        outputPath: file,
      });
      expect(readFileSync(file, 'utf8')).toContain(marker);
      expect(existsSync(stray)).toBe(false);
    });
  },
);

const ENV_HOME = process.env['SUITE_TEST_ENV_HOME'] ?? path.join(homedir(), '.suite-test-env');

describe('backup → restore through bastion-a → bastion-b → pg-private', () => {
  it('runs the tools against the tunnel and restores into a new database', async (ctx) => {
    const store = createMemoryStore();
    const hop = (host: string, port: number) => ({
      alias: null,
      host,
      port,
      user: 'suite',
      auth: 'key' as const,
      keyFile: path.join(ENV_HOME, 'ssh', 'id_ed25519'),
    });
    const base = {
      engine: 'postgres',
      host: 'pg-private',
      port: 5432,
      user: 'postgres',
      safeMode: 'off' as const,
      ssh: { hops: [hop('127.0.0.1', 22022), hop('bastion-b', 22)] },
    };
    const stamp = `suite_${Date.now().toString(36)}_xfer`;
    store.connections.save(connectionConfig({ ...base, id: 'admin', database: 'postgres' }));
    store.connections.save(connectionConfig({ ...base, id: 'src', database: stamp }));
    store.connections.save(connectionConfig({ ...base, id: 'dst', database: `${stamp}_r` }));
    store.settings.set('transfer.toolPaths', toolPathsFromEnv());
    for (const id of ['admin', 'src', 'dst'])
      store.secrets.set(id, 'dbPassword', { ciphertext: 'enc:suite', backend: 'test' });

    const recorded = recordingEvents();
    let services: CoreServices | null = null;
    const events: EventBus = {
      broadcast: (event, payload) => recorded.broadcast(event, payload),
      toOrigin(origin, event, payload) {
        recorded.toOrigin(origin, event, payload);
        // Unknown bastion host keys are accepted once.
        if (event === 'prompt.request' && (payload as PromptRequest).kind === 'hostKey' && services)
          queueMicrotask(() =>
            runtimeInternals(services!).prompts.respond(origin, (payload as PromptRequest).promptId, {
              kind: 'hostKey',
              decision: 'acceptOnce',
            }),
          );
      },
    };
    const dir = mkdtempSync(path.join(tmpdir(), 'suite-transfer-tunnel-'));
    const deps = {
      store,
      main: fakeMain().main,
      drivers: createDriverRegistry([postgresDescriptor, mysqlDescriptor, mariadbDescriptor]),
      events,
      logger: silentLogger,
      paths: { dataDir: dir, tempDir: path.join(dir, 'tmp'), logsDir: path.join(dir, 'logs') },
    };
    const runtime = { ...deps, ...createRuntime(deps) };
    services = { ...runtime, jobs: createJobManager(runtime) };
    // ROB-121: the user chose the key in the connection form.
    await savedGrantsOf(deps).grant('key', [path.join(ENV_HOME, 'ssh', 'id_ed25519')]);
    const s = services;
    const admin = async (sql: string) => {
      const session = await runtimeInternals(s).connections.session('admin', 'tab:admin');
      await session.execute(sql, setupRun());
    };
    cleanups.push(async () => {
      for (const id of ['src', 'dst']) await s.connections.close(id, windowA).catch(() => undefined);
      await admin(`DROP DATABASE IF EXISTS "${stamp}" WITH (FORCE)`).catch(() => undefined);
      await admin(`DROP DATABASE IF EXISTS "${stamp}_r" WITH (FORCE)`).catch(() => undefined);
      await s.connections.close('admin', windowA).catch(() => undefined);
      rmSync(dir, { recursive: true, force: true });
    });

    await s.connections.open('admin', windowA);
    await admin(`CREATE DATABASE "${stamp}"`);
    await s.connections.open('src', windowA);
    skipUnlessUsable(ctx, await toolStatuses(s, 'src', { windowId: null }), ['pg_dump', 'psql']);

    const src = await runtimeInternals(s).connections.session('src', 'tab:setup');
    for (const sql of SETUP.postgres) await src.execute(sql, setupRun());
    const file = path.join(dir, 'tunnel.sql');
    const backup = await startBackup(
      s,
      { connectionId: 'src', database: stamp, filePath: file, options: BACKUP },
      windowA,
    );
    expect(await waitFinished(recorded, backup.jobId)).toMatchObject({ status: 'ok' });
    const restore = await startRestore(
      s,
      { connectionId: 'src', database: `${stamp}_r`, filePath: file, options: RESTORE },
      windowA,
    );
    if (!('jobId' in restore)) throw new Error('expected a job');
    expect(await waitFinished(recorded, restore.jobId)).toMatchObject({ status: 'ok' });
    await s.connections.open('dst', windowA);
    expect(await snapshot(s, 'dst', 'postgres')).toEqual(await snapshot(s, 'src', 'postgres'));
  });
});

// XFER-4: pg_restore 17 sends SET transaction_timeout, which Postgres 14 rejects, so a pg_restore newer than the
// server is refused before anything runs. Skips unless the tools found are a pg_dump that suits pg14 and a newer
// pg_restore (point SUITE_TOOL_PATHS at Postgres 17 tools, e.g. Homebrew's libpq).
describe('restore with a pg_restore newer than the server', () => {
  it('refuses the custom-format restore with a note on matching tools', async (ctx) => {
    const t = await liveTransfer(server('pg14'));
    cleanups.push(t.cleanup);
    t.store.settings.set('transfer.toolPaths', toolPathsFromEnv());
    const tools = await toolStatuses(t.services, 'db', { windowId: null });
    const dump = tools.find((s) => s.name === 'pg_dump');
    const restoreTool = tools.find((s) => s.name === 'pg_restore');
    const major = parseVersion(restoreTool?.version ?? '').major;
    if (!dump?.compatible || restoreTool?.path == null || major === null || major <= 14)
      ctx.skip(
        `needs pg_dump for pg14 and a pg_restore newer than 14 (found ${restoreTool?.version ?? 'none'})`,
      );
    expect(restoreTool?.compatible).toBe(false);

    await t.sql(...SETUP.postgres);
    const file = path.join(t.dir, 'backup.dump');
    const backup = await startBackup(
      t.services,
      { connectionId: 'db', database: t.database, filePath: file, options: { ...BACKUP, format: 'custom' } },
      windowA,
    );
    expect(await t.finished(backup.jobId, 600_000)).toMatchObject({ status: 'ok', error: null });

    const restoredName = `${t.database}_r`;
    cleanups.push(() => t.sql(`DROP DATABASE IF EXISTS "${restoredName}" WITH (FORCE)`));
    await expect(
      startRestore(
        t.services,
        { connectionId: 'db', database: restoredName, filePath: file, options: RESTORE },
        windowA,
      ),
    ).rejects.toMatchObject({
      code: 'TOOL_FAILED',
      message: `pg_restore ${major} is newer than the server (14); install pg_restore 14, or set its path.`,
    });
  });
});

// ROB-108: MySQL 9 clients no longer have mysql_native_password, which MariaDB accounts sign in with by default, so
// for MariaDB they are reported unsuitable and never chosen; run anyway, the failure says why. Skips unless the mysql
// found is MySQL's own, version 9 or newer (Homebrew's mysql, say).
describe('a MySQL 9 client on mariadb118', () => {
  it('is reported unsuitable, never chosen, and explained when it runs anyway', async (ctx) => {
    const t = await liveTransfer(server('mariadb118'));
    cleanups.push(t.cleanup);
    t.store.settings.set('transfer.toolPaths', toolPathsFromEnv());
    const tools = await toolStatuses(t.services, 'db', { windowId: null });
    const status = (name: string) => tools.find((s) => s.name === name);
    const mysql = status('mysql');
    const major = parseVersion(mysql?.version ?? '').major;
    if (!mysql?.path || major === null || major < 9 || /mariadb/i.test(mysql.version ?? ''))
      return ctx.skip(`needs MySQL's own mysql 9 or newer (found ${mysql?.version ?? 'none'})`);
    expect(mysql.compatible).toBe(false);
    expect(mysql.note).toContain("is MySQL's client, which can't sign in to MariaDB");

    // Without MariaDB's own tools, Backup and Restore stop before running anything.
    const file = path.join(t.dir, 'restore.sql');
    writeFileSync(file, 'SELECT 1;\n');
    if (status('mariadb')?.path === null)
      await expect(
        startRestore(
          t.services,
          { connectionId: 'db', database: t.database, filePath: file, options: RESTORE },
          windowA,
        ),
      ).rejects.toMatchObject({ code: 'TOOL_FAILED', message: mysql.note });
    const mysqldump = status('mysqldump');
    if (status('mariadb-dump')?.path === null && mysqldump?.compatible === false)
      await expect(
        startBackup(
          t.services,
          { connectionId: 'db', database: t.database, filePath: path.join(t.dir, 'b.sql'), options: BACKUP },
          windowA,
        ),
      ).rejects.toMatchObject({ code: 'TOOL_FAILED', message: mysqldump.note });

    const endpoint = await t.services.connections.toolEndpoint('db', t.database, windowA);
    const command = mysql.path;
    await expect(
      withMysqlOptionFile(await toolTempDir(t.services), endpoint, 'mysql', (optionFile) =>
        runTool({
          command,
          args: [`--defaults-extra-file=${optionFile}`, '-e', 'SELECT 1'],
          env: {},
          signal: new AbortController().signal,
          secrets: [endpoint.password],
          onOutput: () => undefined,
        }),
      ),
    ).rejects.toMatchObject({
      code: 'TOOL_FAILED',
      message:
        `${command} can't sign in: it doesn't have the mysql_native_password authentication plugin this account ` +
        'uses, which MySQL 9 clients no longer include.',
    });
  });
});
