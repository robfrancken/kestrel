import type { ConnectionDraft, CsvImportOptions, ObjectRef } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { ids, record, setup, until } from './helpers';

let teardown: (() => void) | null = null;
afterEach(() => teardown?.());
const start = (scenario?: 'errors') => {
  const harness = setup(scenario ? { scenario } : {});
  teardown = harness.close;
  return harness;
};

describe('fixture connections', () => {
  it('has prod-eu, staging-shop, dev-maria and local.sqlite in two groups', async () => {
    const { core } = start();
    const { connections, groups } = await core.connections.list();
    expect(groups).toHaveLength(2);
    expect(connections.map((c) => [c.name, c.engine, c.environment]).sort()).toEqual([
      ['dev-maria', 'mariadb', 'development'],
      ['local.sqlite', 'sqlite', 'local'],
      ['prod-eu', 'postgres', 'production'],
      ['staging-shop', 'mysql', 'staging'],
    ]);
    expect(connections.find((c) => c.name === 'prod-eu')?.ssh?.hops).toHaveLength(2);
  });
});

const libsqlDraft: ConnectionDraft = {
  name: 'turso',
  engine: 'libsql',
  groupId: null,
  color: null,
  environment: 'development',
  safeMode: 'default',
  host: 'mydb-myorg.turso.io',
  port: 443,
  socketPath: null,
  database: null,
  user: null,
  file: null,
  ssl: { mode: 'verify-full', caFile: null, certFile: null, keyFile: null },
  ssh: null,
  options: {},
  secretPolicy: {},
};

const duckdbDraft: ConnectionDraft = {
  ...libsqlDraft,
  name: 'orders.parquet',
  engine: 'duckdb',
  host: null,
  port: null,
  file: '/data/orders.parquet',
  ssl: { mode: 'disable', caFile: null, certFile: null, keyFile: null },
};

const sqlserverDraft: ConnectionDraft = {
  ...libsqlDraft,
  name: 'orders',
  engine: 'sqlserver',
  host: 'mssql.example.test',
  port: 1433,
  user: 'sa',
};

// WP 5.6 (plan §2.8): both on the Postgres data, each with its own server version.
const cockroachdbDraft: ConnectionDraft = {
  ...libsqlDraft,
  name: 'crdb',
  engine: 'cockroachdb',
  host: '127.0.0.1',
  port: 26257,
  database: 'defaultdb',
  user: 'suite',
  ssl: { mode: 'require', caFile: null, certFile: null, keyFile: null },
};
const redshiftDraft: ConnectionDraft = {
  ...cockroachdbDraft,
  name: 'warehouse',
  engine: 'redshift',
  host: 'warehouse.example.test',
  port: 5439,
  database: 'dev',
  ssl: { mode: 'verify-full', caFile: null, certFile: null, keyFile: null },
};

// WP 5.5 (plan §2.17): on the MySQL data, databases without schemas, with ClickHouse's own version.
const clickhouseDraft: ConnectionDraft = {
  ...libsqlDraft,
  name: 'events',
  engine: 'clickhouse',
  host: 'abc123.eu-west-1.aws.clickhouse.cloud',
  port: 8443,
  database: 'shop',
  user: 'default',
};

describe('connections.open', () => {
  it('asks about prod-eu’s host key the first time, then remembers an accepted-and-saved key', async () => {
    const { core } = start();
    const events = record(core, ['connection.state', 'prompt.request']);
    core.on('prompt.request', (p) => {
      void core.prompts.respond({
        promptId: p.promptId,
        response: { kind: 'hostKey', decision: 'acceptAndSave' },
      });
    });
    const info = await core.connections.open({ id: ids.prodEu });
    expect(info).toMatchObject({
      engine: 'postgres',
      currentDatabase: 'shop',
      currentSchema: 'public',
      safety: { level: 'confirmWrites', source: 'environmentDefault' },
    });
    const prompts = events.filter((e) => e.name === 'prompt.request').map((e) => e.payload);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toMatchObject({ kind: 'hostKey', hop: 0, host: 'bastion.eu.example.com', port: 22 });
    expect(
      events.filter((e) => e.name === 'connection.state').map((e) => (e.payload as { state: string }).state),
    ).toEqual(['opening', 'sshConnecting', 'sshConnecting', 'connecting', 'ready']);
    expect(
      (await core.knownHosts.list()).some((k) => k.host === 'bastion.eu.example.com' && k.source === 'suite'),
    ).toBe(true);
    await core.connections.close({ id: ids.prodEu });
    const again = record(core, ['prompt.request']);
    await core.connections.open({ id: ids.prodEu });
    expect(again).toEqual([]);
  });

  it('fails with SSH_HOST_KEY_UNKNOWN when the key is rejected', async () => {
    const { core } = start();
    core.on('prompt.request', (p) => {
      void core.prompts.respond({ promptId: p.promptId, response: { kind: 'hostKey', decision: 'reject' } });
    });
    await expect(core.connections.open({ id: ids.prodEu })).rejects.toMatchObject({
      code: 'SSH_HOST_KEY_UNKNOWN',
    });
    expect(await core.connections.state({ id: ids.prodEu })).toMatchObject({
      state: 'error',
      error: { code: 'SSH_HOST_KEY_UNKNOWN' },
    });
  });

  it('asks dev-maria for its password, and fails with PROMPT_CANCELLED when none is given', async () => {
    const { core } = start();
    core.on('prompt.request', (p) => {
      expect(p).toMatchObject({ kind: 'secret', secret: 'dbPassword', canRemember: true });
      void core.prompts.respond({
        promptId: p.promptId,
        response: { kind: 'secret', value: null, remember: false },
      });
    });
    await expect(core.connections.open({ id: ids.devMaria })).rejects.toMatchObject({
      code: 'PROMPT_CANCELLED',
    });
  });

  it('cancels the prompt when the open request is cancelled', async () => {
    const { core } = start();
    const cancelled = record(core, ['prompt.cancelled']);
    const controller = new AbortController();
    const opening = core.connections.open({ id: ids.prodEu }, { signal: controller.signal });
    await until(() => true);
    await new Promise((resolve) => setTimeout(resolve, 80));
    controller.abort();
    await expect(opening).rejects.toMatchObject({ code: 'CANCELLED' });
    await until(() => cancelled.length === 1);
  });

  it('fails each fixture connection differently in the errors scenario', async () => {
    const { core } = start('errors');
    await expect(core.connections.open({ id: ids.stagingShop })).rejects.toMatchObject({
      code: 'CONNECTION_REFUSED',
    });
    // dev-maria asks for its password first, as the core's test does; the server then refuses the sign-in.
    core.on('prompt.request', (p) => {
      void core.prompts.respond({
        promptId: p.promptId,
        response: { kind: 'secret', value: 'pw', remember: false },
      });
    });
    const test = await core.connections.test({
      draft: { ...(await core.connections.get({ id: ids.devMaria })) },
    });
    expect(test.ok).toBe(false);
    expect(test.steps.find((s) => s.status === 'error')).toMatchObject({
      step: 'auth',
      error: { code: 'AUTH_FAILED' },
    });
  });

  it('opens a libSQL connection on its SQLite data, reporting libSQL’s version and capabilities', async () => {
    const { core } = start();
    const saved = await core.connections.save({ draft: libsqlDraft });
    const info = await core.connections.open({ id: saved.id });
    expect(info).toMatchObject({
      engine: 'libsql',
      serverVersion: 'libSQL 3.45.1',
      capabilities: { schemas: false, backup: null },
    });
    const tested = await core.connections.test({ draft: libsqlDraft });
    expect(tested).toMatchObject({ ok: true, serverVersion: 'libSQL 3.45.1' });
  });

  it('opens a DuckDB connection on the Postgres data, reporting DuckDB’s version and capabilities', async () => {
    const { core } = start();
    const saved = await core.connections.save({ draft: duckdbDraft });
    const info = await core.connections.open({ id: saved.id });
    expect(info).toMatchObject({
      engine: 'duckdb',
      serverVersion: 'DuckDB 1.5.6',
      serverVersionNumber: 1005006,
      capabilities: { schemas: true, multipleDatabases: false, backup: null },
    });
    expect(await core.connections.test({ draft: duckdbDraft })).toMatchObject({
      ok: true,
      serverVersion: 'DuckDB 1.5.6',
    });
  });

  it('opens a SQL Server connection on the Postgres data, reporting SQL Server’s version and capabilities', async () => {
    const { core } = start();
    const saved = await core.connections.save({ draft: sqlserverDraft });
    const info = await core.connections.open({ id: saved.id });
    expect(info).toMatchObject({
      engine: 'sqlserver',
      serverVersion: 'Microsoft SQL Server 2022 (RTM-CU27-GDR1) 16.0.4215.2',
      serverVersionNumber: 160042,
      capabilities: { schemas: true, multipleDatabases: true, backup: null },
    });
    expect(await core.connections.test({ draft: sqlserverDraft })).toMatchObject({
      ok: true,
      serverVersion: 'Microsoft SQL Server 2022 (RTM-CU27-GDR1) 16.0.4215.2',
    });
  });

  it('opens CockroachDB and Amazon Redshift connections on the Postgres data, each reporting its own version', async () => {
    const { core } = start();
    for (const [draft, serverVersion, serverVersionNumber, capabilities] of [
      [cockroachdbDraft, 'CockroachDB CCL v25.4.18', 250418, { transactionalDdl: false, returning: 'full' }],
      [redshiftDraft, 'Redshift 1.0.85742', 85742, { returning: 'none', savepoints: false }],
    ] as const) {
      const saved = await core.connections.save({ draft });
      const info = await core.connections.open({ id: saved.id });
      expect(info, draft.engine).toMatchObject({
        engine: draft.engine,
        serverVersion,
        serverVersionNumber,
        capabilities,
      });
      expect(await core.connections.test({ draft })).toMatchObject({ ok: true, serverVersion });
      const nodes = await core.schema.objects({ connectionId: saved.id, database: 'shop', schema: 'public' });
      expect(
        nodes.map((n) => n.ref.name),
        draft.engine,
      ).toContain('orders');
    }
  });

  it('opens a ClickHouse connection on the MySQL data, its table pages not editable for asyncMutations', async () => {
    const { core } = start();
    const saved = await core.connections.save({ draft: clickhouseDraft });
    const info = await core.connections.open({ id: saved.id });
    expect(info).toMatchObject({
      engine: 'clickhouse',
      serverVersion: '26.8.36.3',
      serverVersionNumber: 260836,
      currentSchema: null,
      capabilities: { schemas: false, transactions: false, rowEdits: false, alterColumnParts: ['comment'] },
    });
    expect(await core.connections.test({ draft: clickhouseDraft })).toMatchObject({
      ok: true,
      serverVersion: '26.8.36.3',
    });
    const ref: ObjectRef = {
      connectionId: saved.id,
      database: 'shop',
      schema: null,
      name: 'orders',
      kind: 'table',
    };
    const page = await core.table.page({ ref, filters: null, sort: [], offset: 0, limit: 5 });
    expect(page.rows.length).toBeGreaterThan(0);
    expect(page.result).toMatchObject({ editable: null, notEditableReason: 'asyncMutations' });
  });

  it('rejects calls that need an open connection', async () => {
    const { core } = start();
    await expect(
      core.sessions.state({ connectionId: ids.stagingShop, sessionKey: 'browse' }),
    ).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });
});

// WP 5.6 (review of #456, follow-up 1): the core's refusals, copied.
describe('Amazon Redshift, refused as the core refuses it', () => {
  const plain = { mode: 'disable', caFile: null, certFile: null, keyFile: null } as const;
  const refusal = {
    code: 'INVALID_INPUT',
    message: 'Amazon Redshift connections without TLS go only to a server on this computer.',
    hint: 'Choose a TLS mode such as verify-full, or connect through an SSH tunnel.',
  };

  it('refuses a connection without TLS to another computer, on open and on test', async () => {
    const { core } = start();
    const draft: ConnectionDraft = { ...redshiftDraft, ssl: plain };
    const saved = await core.connections.save({ draft });
    await expect(core.connections.open({ id: saved.id })).rejects.toMatchObject(refusal);
    expect(await core.connections.state({ id: saved.id })).toMatchObject({
      state: 'error',
      error: { code: 'INVALID_INPUT' },
    });
    // As the core's test reports a driver refusal: the steps before `ready` pass, and `ready` fails.
    const result = await core.connections.test({ draft });
    expect(result).toMatchObject({ ok: false, serverVersion: null });
    expect(result.steps.map((s) => [s.step, s.status])).toEqual([
      ['tcp', 'ok'],
      ['tls', 'skipped'],
      ['auth', 'ok'],
      ['ready', 'error'],
    ]);
    expect(result.steps.at(-1)).toMatchObject({ message: refusal.message, error: refusal });
  });

  it('lets a connection without TLS reach this computer, a socket or an SSH tunnel, and other engines anywhere', async () => {
    const { core } = start();
    const drafts: ConnectionDraft[] = [
      ...['localhost', '127.0.0.1', '127.8.9.10', '[::1]', 'LOCALHOST'].map((host) => ({
        ...redshiftDraft,
        host,
        ssl: plain,
      })),
      { ...redshiftDraft, host: null, socketPath: '/tmp/.s.PGSQL.5439', ssl: plain },
      {
        ...redshiftDraft,
        ssl: plain,
        ssh: {
          hops: [
            {
              alias: null,
              host: 'bastion.example.test',
              port: 22,
              user: 'suite',
              auth: 'agent',
              keyFile: null,
            },
          ],
        },
      },
      { ...cockroachdbDraft, host: 'crdb.example.test', ssl: plain },
    ];
    for (const draft of drafts)
      expect(await core.connections.test({ draft }), draft.host ?? draft.socketPath ?? '').toMatchObject({
        ok: true,
      });
  });

  it('refuses skipping bad rows inside one transaction, which takes savepoints Redshift lacks', async () => {
    const { core } = start();
    const saved = await core.connections.save({ draft: redshiftDraft });
    await core.connections.open({ id: saved.id });
    const ref: ObjectRef = {
      connectionId: saved.id,
      database: 'shop',
      schema: 'public',
      name: 'orders',
      kind: 'table',
    };
    const options: CsvImportOptions = {
      encoding: 'utf8',
      delimiter: ',',
      quote: '"',
      header: true,
      nullText: null,
      emptyAsNull: false,
      trim: true,
      useTransaction: true,
      onError: 'skip',
      batchRows: 500,
    };
    const params = {
      filePath: '/tmp/orders.csv',
      target: { kind: 'existing' as const, ref },
      mapping: [{ source: 0, target: 'id' }],
    };
    await expect(core.transfer.importCsv({ ...params, options })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      message:
        "Amazon Redshift has no savepoints, so bad rows can't be skipped inside one transaction. Import without a transaction, or stop at the first bad row.",
    });
    for (const allowed of [
      { ...options, useTransaction: false },
      { ...options, onError: 'abort' },
    ] satisfies CsvImportOptions[])
      expect(await core.transfer.importCsv({ ...params, options: allowed })).toEqual({
        jobId: expect.any(String) as string,
      });
  });
});

describe('connections.test, parseUrl, save and files', () => {
  it('reports each step, failing at tcp for an unreachable host', async () => {
    const { core } = start();
    const draft = { ...(await core.connections.get({ id: ids.stagingShop })), host: 'invalid.example.com' };
    const result = await core.connections.test({ draft });
    expect(result).toMatchObject({ ok: false, serverVersion: null });
    expect(result.steps.map((s) => [s.step, s.status])).toEqual([
      ['tcp', 'error'],
      ['tls', 'skipped'],
    ]);
  });

  // fix/test-secret-endpoint, as the core: a saved connection's own password goes only to the endpoint it was saved for.
  it('sends a stored password only to the endpoint it was saved for, and a typed one anywhere', async () => {
    const { core } = start();
    const config = await core.connections.get({ id: ids.stagingShop });
    expect((await core.connections.test({ draft: config })).ok).toBe(true);
    const moved = await core.connections.test({ draft: { ...config, host: 'shop-replica.internal' } });
    expect(moved.ok).toBe(false);
    expect(moved.steps.find((s) => s.step === 'auth')).toMatchObject({
      status: 'error',
      error: { code: 'AUTH_FAILED' },
    });
    const typed = await core.connections.test({
      draft: { ...config, host: 'shop-replica.internal', secrets: { dbPassword: 'pw' } },
    });
    expect(typed.ok).toBe(true);
  });

  it("asks for a saved connection's password only while the draft keeps its endpoint", async () => {
    const { core } = start();
    const config = await core.connections.get({ id: ids.devMaria });
    const asked: string[] = [];
    core.on('prompt.request', (p) => {
      asked.push(p.kind);
      void core.prompts.respond({
        promptId: p.promptId,
        response: { kind: 'secret', value: null, remember: false },
      });
    });
    const kept = await core.connections.test({ draft: config });
    expect(kept.ok).toBe(false);
    expect(kept.steps.at(-1)).toMatchObject({
      step: 'ready',
      status: 'error',
      error: { code: 'PROMPT_CANCELLED' },
    });
    expect(asked).toEqual(['secret']);
    const moved = await core.connections.test({ draft: { ...config, port: 3307 } });
    expect(moved.ok).toBe(false);
    expect(asked).toEqual(['secret']);
  });

  it('parses connection URLs and file paths', async () => {
    const { core } = start();
    expect(
      await core.connections.parseUrl({
        url: 'postgresql://ada:s%40cret@db.example.com:6543/app?sslmode=verify-full&search_path=x&foo=1',
      }),
    ).toEqual({
      draft: {
        engine: 'postgres',
        host: 'db.example.com',
        port: 6543,
        database: 'app',
        user: 'ada',
        secrets: { dbPassword: 's@cret' },
        ssl: { mode: 'verify-full', caFile: null, certFile: null, keyFile: null },
        options: { search_path: 'x' },
      },
      warnings: ['Ignored the "foo" parameter.'],
    });
    expect((await core.connections.parseUrl({ url: 'mariadb://root@localhost/shop' })).draft).toMatchObject({
      engine: 'mariadb',
      port: 3306,
    });
    expect((await core.connections.parseUrl({ url: '/Users/ada/app.db' })).draft).toEqual({
      engine: 'sqlite',
      file: '/Users/ada/app.db',
    });
    expect(
      await core.connections.parseUrl({ url: 'libsql://mydb-myorg.turso.io?authToken=t0k&x=1' }),
    ).toEqual({
      draft: {
        engine: 'libsql',
        host: 'mydb-myorg.turso.io',
        port: null,
        ssl: { mode: 'verify-full', caFile: null, certFile: null, keyFile: null },
        secrets: { dbPassword: 't0k' },
      },
      warnings: ['The URL parameter “x” was ignored.'],
    });
    expect((await core.connections.parseUrl({ url: 'libsql://127.0.0.1:8080?tls=0' })).draft).toMatchObject({
      port: 8080,
      ssl: { mode: 'disable' },
    });
    // WP 5.5 (plan §2.2): as @suite/driver-clickhouse reads them, the password into the secrets only.
    expect(
      await core.connections.parseUrl({
        url: 'clickhouse://ada:s%40cret@abc.clickhouse.cloud/events?max_threads=4&async_insert=1&x-y=1',
      }),
    ).toEqual({
      draft: {
        engine: 'clickhouse',
        host: 'abc.clickhouse.cloud',
        port: null,
        user: 'ada',
        database: 'events',
        ssl: { mode: 'verify-full', caFile: null, certFile: null, keyFile: null },
        options: { settings: 'max_threads=4\nasync_insert=1' },
        secrets: { dbPassword: 's@cret' },
      },
      warnings: ['The URL parameter “x-y” was ignored.'],
    });
    expect((await core.connections.parseUrl({ url: 'ch://127.0.0.1:8123?secure=false' })).draft).toEqual({
      engine: 'clickhouse',
      host: '127.0.0.1',
      port: 8123,
      ssl: { mode: 'disable', caFile: null, certFile: null, keyFile: null },
    });
    expect(await core.connections.parseUrl({ url: '/data/orders.PARQUET' })).toEqual({
      draft: { engine: 'duckdb', file: '/data/orders.PARQUET' },
      warnings: [],
    });
    expect(await core.connections.parseUrl({ url: 'duckdb:///data/shop.duckdb?create=true' })).toEqual({
      draft: { engine: 'duckdb', file: '/data/shop.duckdb', options: { create: 'true' } },
      warnings: [],
    });
    expect((await core.connections.parseUrl({ url: 'duckdb://:memory:' })).draft).toEqual({
      engine: 'duckdb',
      file: ':memory:',
    });
    // WP 5.3 plan §2.2, as @suite/driver-sqlserver reads them: the password to the secrets, `;key=value` pairs.
    expect(await core.connections.parseUrl({ url: 'mssql://sa:pw-7c2e91@db.example.test/shop' })).toEqual({
      draft: {
        engine: 'sqlserver',
        host: 'db.example.test',
        port: 1433,
        user: 'sa',
        database: 'shop',
        ssl: { mode: 'verify-full', caFile: null, certFile: null, keyFile: null },
        secrets: { dbPassword: 'pw-7c2e91' },
      },
      warnings: [],
    });
    expect(
      await core.connections.parseUrl({
        url: 'sqlserver://db\\SQLEXPRESS:14330;Initial Catalog=shop;encrypt=strict;appName=x;password=p;tail=q',
      }),
    ).toEqual({
      draft: {
        engine: 'sqlserver',
        host: 'db',
        port: 14330,
        database: 'shop',
        ssl: { mode: 'verify-full', caFile: null, certFile: null, keyFile: null },
        options: { strictEncryption: 'true' },
        secrets: { dbPassword: 'p' },
      },
      warnings: [
        'The URL parameter appName is not supported and is ignored.',
        "A parameter after the password is not supported and is ignored. A password that holds ';' goes in braces: password={…}.",
        "Named instances are reached by their port: enter the instance's port.",
      ],
    });
    expect(
      (await core.connections.parseUrl({ url: 'sqlserver://127.0.0.1;encrypt=false' })).draft,
    ).toMatchObject({ ssl: { mode: 'disable' } });
    expect(
      (await core.connections.parseUrl({ url: 'mssql://h?trustServerCertificate=true' })).draft,
    ).toMatchObject({ ssl: { mode: 'require' } });
    await expect(core.connections.parseUrl({ url: 'redis://x' })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });

  it('keeps secrets write-only: saving records which exist, never their values', async () => {
    const { core } = start();
    const config = await core.connections.get({ id: ids.localSqlite });
    const saved = await core.connections.save({ draft: { ...config, secrets: { 'sshPassword:0': 'pw' } } });
    expect(saved.storedSecrets).toEqual(['sshPassword:0']);
    expect(JSON.stringify(await core.connections.list())).not.toContain('"pw"');
    const cleared = await core.connections.save({ draft: { ...config, secrets: { 'sshPassword:0': null } } });
    expect(cleared.storedSecrets).toEqual([]);
  });

  it('exports and re-imports connections without secrets', async () => {
    const { core, mock } = start();
    await core.connections.exportFile({ ids: [ids.prodEu], filePath: '/x/conns.json' });
    expect(mock.state.files.get('/x/conns.json')).not.toContain('storedSecrets');
    const { imported } = await core.connections.importFile({ filePath: '/x/conns.json' });
    expect((await core.connections.get({ id: imported[0] ?? '' })).storedSecrets).toEqual([]);
    await expect(core.connections.importFile({ filePath: '/nope.json' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });
});

// Database 1.x §7.1–§7.2 (WP 10.5): the mock never runs a program; it simulates the pre-connect state, its failures and
// the startup statements' console entries.
describe('startup SQL and the pre-connect command', () => {
  const command = (name: string, timeoutSeconds = 30) => ({
    command: name,
    args: ['--profile', 'dev'],
    env: {},
    cwd: null,
    output: 'password' as const,
    timeoutSeconds,
  });
  const withFields = async (
    core: ReturnType<typeof start>['core'],
    fields: { startupSql?: string | null; preConnect?: ReturnType<typeof command> | null },
  ) => {
    const config = await core.connections.get({ id: ids.stagingShop });
    await core.connections.save({ draft: { ...config, ...fields } });
  };
  const states = (events: { name: string; payload: unknown }[]): string[] =>
    events.filter((e) => e.name === 'connection.state').map((e) => (e.payload as { state: string }).state);

  it('runs the command before connecting, as state preConnecting', async () => {
    const { core } = start();
    await withFields(core, { preConnect: command('/opt/homebrew/bin/aws') });
    const events = record(core, ['connection.state']);
    await core.connections.open({ id: ids.stagingShop });
    expect(states(events)).toEqual(['opening', 'preConnecting', 'connecting', 'ready']);
  });

  it('fails the open as `fail` and `decline` commands would, with phase preConnect', async () => {
    const { core } = start();
    await withFields(core, { preConnect: command('/usr/bin/fail') });
    await expect(core.connections.open({ id: ids.stagingShop })).rejects.toMatchObject({
      code: 'TOOL_FAILED',
      message: 'fail failed (exit code 1)',
      data: { phase: 'preConnect', exitCode: 1 },
    });
    expect(await core.connections.state({ id: ids.stagingShop })).toMatchObject({ state: 'error' });
    await withFields(core, { preConnect: command('decline') });
    await expect(core.connections.open({ id: ids.stagingShop })).rejects.toMatchObject({
      code: 'PROMPT_CANCELLED',
      data: { phase: 'preConnect' },
    });
  });

  it('cancels a running command when the connection closes, and times out a `wait` command', async () => {
    const { core } = start();
    await withFields(core, { preConnect: command('wait') });
    const events = record(core, ['connection.state']);
    const opening = core.connections.open({ id: ids.stagingShop });
    await until(() => states(events).includes('preConnecting'));
    await core.connections.close({ id: ids.stagingShop });
    await expect(opening).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(await core.connections.state({ id: ids.stagingShop })).toMatchObject({ state: 'closed' });
    expect(states(events)).not.toContain('connecting');

    await withFields(core, { preConnect: command('wait', 1) });
    await expect(core.connections.open({ id: ids.stagingShop })).rejects.toMatchObject({
      code: 'TIMEOUT',
      data: { phase: 'preConnect' },
    });
  });

  it('logs each startup statement with origin startup, for the meta session and each session it opens', async () => {
    const { core } = start();
    await withFields(core, { startupSql: 'SET NAMES utf8mb4;\n-- note\n;SELECT 1' });
    const entries = record(core, ['console.entry']);
    await core.connections.open({ id: ids.stagingShop });
    await core.sessions.configure({ connectionId: ids.stagingShop, sessionKey: 'tab:1', database: 'shop' });
    await core.sessions.configure({ connectionId: ids.stagingShop, sessionKey: 'tab:1', database: 'shop' });
    expect(entries.map((e) => [e.payload.sessionKey, e.payload.origin, e.payload.sql])).toEqual([
      ['meta', 'startup', 'SET NAMES utf8mb4'],
      ['meta', 'startup', 'SELECT 1'],
      ['tab:1', 'startup', 'SET NAMES utf8mb4'],
      ['tab:1', 'startup', 'SELECT 1'],
    ]);
    expect(entries[0]?.payload).toMatchObject({ connectionId: ids.stagingShop, status: 'ok', error: null });
  });

  it('reports Test connection steps the way the core does', async () => {
    const { core } = start();
    const config = await core.connections.get({ id: ids.stagingShop });
    const ok = await core.connections.test({
      draft: {
        ...config,
        preConnect: command('aws'),
        startupSql: 'SET NAMES utf8mb4;;\n-- only a comment\n',
      },
    });
    expect(ok.ok).toBe(true);
    expect(ok.steps[0]).toMatchObject({ step: 'preConnect', status: 'ok', message: '/usr/local/bin/aws' });
    expect(ok.steps.find((s) => s.step === 'startup')).toMatchObject({
      status: 'ok',
      message: '1 statement',
    });

    const refused = await core.connections.test({
      draft: { ...config, startupSql: 'SET NAMES utf8mb4; INSERT INTO t VALUES (1)' },
    });
    expect(refused.steps.find((s) => s.step === 'startup')).toMatchObject({
      status: 'error',
      error: {
        code: 'READ_ONLY_VIOLATION',
        message: 'Startup SQL, statement 2: Startup SQL may only change session settings or read',
        hint: "Edit the connection's startup SQL",
      },
    });

    // A backslash is refused in the statement that holds it, as the core checks each statement alone.
    const backslash = await core.connections.test({
      draft: { ...config, startupSql: "SET NAMES utf8mb4; SET @x = '\\', GLOBAL max_connections = 1 -- '" },
    });
    expect(backslash.steps.find((s) => s.step === 'startup')).toMatchObject({
      status: 'error',
      error: {
        code: 'READ_ONLY_VIOLATION',
        message:
          "Startup SQL, statement 2: Startup SQL can't contain a backslash on this engine: the server's settings decide whether it escapes a quote",
      },
    });

    const hops = {
      hops: [{ alias: null, host: 'jump', port: null, user: null, auth: 'auto' as const, keyFile: null }],
    };
    const failed = await core.connections.test({
      draft: { ...config, ssh: hops, preConnect: command('fail') },
    });
    expect(failed.steps.map((s) => [s.step, s.status, s.hop])).toEqual([
      ['preConnect', 'error', undefined],
      ['sshHop', 'skipped', 0],
      ['tcp', 'skipped', undefined],
      ['tls', 'skipped', undefined],
      ['auth', 'skipped', undefined],
      ['ready', 'skipped', undefined],
    ]);
  });
});
