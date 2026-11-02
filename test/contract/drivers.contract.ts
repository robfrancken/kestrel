import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { ConnectionDraft } from '@suite/contracts';
import { silentLogger, startCore } from '@suite/core';
import { createMockCore } from '@suite/mock-core';
import { createCoreClient, createMemoryPair, type CoreClient } from '@suite/rpc';
import { expect, onTestFinished } from 'vitest';

import { installFakeDriver } from '../../packages/core/test/external-drivers/fixtures/install-fake';
import { contract, type ContractContext } from './_harness';

// drivers.* (spec 02 §5.2). Owner: WP 1.6 (spec 02 §6.4). The core answers from its driver registry.

const EXPECTED = {
  postgres: {
    defaultPort: 5432,
    urlSchemes: ['postgres', 'postgresql'],
    fileExtensions: [],
    schemas: true,
    multipleDatabases: true,
    transactionalDdl: true,
    returning: 'full',
  },
  // WP 5.6 (plan §2.2, §2.3): profiles of the Postgres driver, with schema changes outside a transaction.
  cockroachdb: {
    defaultPort: 26257,
    urlSchemes: ['cockroachdb'],
    fileExtensions: [],
    schemas: true,
    multipleDatabases: true,
    transactionalDdl: false,
    returning: 'full',
  },
  redshift: {
    defaultPort: 5439,
    urlSchemes: ['redshift'],
    fileExtensions: [],
    schemas: true,
    multipleDatabases: true,
    transactionalDdl: false,
    returning: 'none',
  },
  mysql: {
    defaultPort: 3306,
    urlSchemes: ['mysql'],
    fileExtensions: [],
    schemas: false,
    multipleDatabases: true,
    transactionalDdl: false,
    returning: 'none',
  },
  mariadb: {
    defaultPort: 3306,
    urlSchemes: ['mariadb'],
    fileExtensions: [],
    schemas: false,
    multipleDatabases: true,
    transactionalDdl: false,
    returning: 'insertDelete',
  },
  duckdb: {
    defaultPort: null,
    urlSchemes: ['duckdb'],
    fileExtensions: ['duckdb', 'ddb', 'parquet', 'csv', 'tsv', 'json', 'jsonl', 'ndjson'],
    schemas: true,
    multipleDatabases: false,
    transactionalDdl: true,
    returning: 'full',
  },
  libsql: {
    defaultPort: 443,
    urlSchemes: ['libsql'],
    fileExtensions: [],
    schemas: false,
    multipleDatabases: false,
    transactionalDdl: true,
    returning: 'full',
  },
  // WP 5.5 (plan §2.2, §2.12): over HTTP, with no transactions and no row edits.
  clickhouse: {
    defaultPort: 8443,
    urlSchemes: ['clickhouse', 'ch'],
    fileExtensions: [],
    schemas: false,
    multipleDatabases: true,
    transactionalDdl: false,
    returning: 'none',
    transactions: false,
    rowEdits: false,
  },
  sqlserver: {
    defaultPort: 1433,
    urlSchemes: ['sqlserver', 'mssql'],
    fileExtensions: [],
    schemas: true,
    multipleDatabases: true,
    transactionalDdl: true,
    returning: 'full',
  },
  sqlite: {
    defaultPort: null,
    urlSchemes: ['sqlite'],
    fileExtensions: ['sqlite', 'sqlite3', 'db', 'db3'],
    schemas: false,
    multipleDatabases: false,
    transactionalDdl: true,
    returning: 'full',
  },
} as const;

/**
 * A window on a target with drivers from outside {brand} installed (WP 5.1): on the mock, its `externalDrivers`
 * scenario (csv-files 0.1.0, served by its SQLite engine, and legacy-x, which speaks protocol 2.0). The core installs
 * none until 5.1's host lands (PR 6), so its cases are mock-only until then.
 */
/**
 * A target with the mock's `externalDrivers` scenario: CSV files from the `csv-files` driver, and `legacy-x`, which
 * speaks protocol 2.0 and is listed unavailable. The core's is a fresh core whose data folder holds both, installed
 * from the fake driver (WP 5.1 PR 6); discovery runs at its start, and neither process starts until a connect.
 */
async function withExternalDrivers({ target }: ContractContext): Promise<CoreClient> {
  if (target === 'mock') {
    const mock = createMockCore({ scenario: 'externalDrivers', validateResults: true });
    onTestFinished(() => mock.close());
    return mock.createClient({ windowId: 'contract', validateResults: true });
  }
  const dataDir = mkdtempSync(path.join(tmpdir(), 'suite-contract-drivers-'));
  await installFakeDriver(dataDir, { id: 'csv-files', engine: 'csv' });
  await installFakeDriver(dataDir, { id: 'legacy-x', version: '2.0.0', engine: 'legacy-x', protocol: '2.0' });
  const core = startCore({
    parentPort: null,
    paths: { dataDir, tempDir: path.join(dataDir, 'tmp'), logsDir: path.join(dataDir, 'logs') },
    logger: silentLogger,
    validateResults: true,
  });
  onTestFinished(() => {
    core.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  const [transport, server] = createMemoryPair();
  core.connect(server);
  return createCoreClient(transport, { windowId: 'contract', validateResults: true });
}

const fileDraft = (engine: string): ConnectionDraft => ({
  name: engine,
  engine,
  groupId: null,
  color: null,
  environment: 'development',
  safeMode: 'default',
  host: null,
  port: null,
  socketPath: null,
  database: null,
  user: null,
  file: '/data/sales',
  ssl: { mode: 'disable', caFile: null, certFile: null, keyFile: null },
  ssh: null,
  options: {},
  secretPolicy: {},
});

contract('drivers', ({ test }) => {
  test('lists the nine built-in engines', async ({ core }) => {
    const drivers = await core.drivers.list();
    expect(drivers.map((d) => d.engine).sort()).toEqual([
      'clickhouse',
      'cockroachdb',
      'duckdb',
      'libsql',
      'mariadb',
      'mysql',
      'postgres',
      'redshift',
      'sqlite',
      'sqlserver',
    ]);
  });

  test('describes each engine’s ports, URL schemes, files and capabilities', async ({ core }) => {
    for (const driver of await core.drivers.list()) {
      const expected = EXPECTED[driver.engine as keyof typeof EXPECTED];
      expect(driver, driver.engine).toMatchObject({
        defaultPort: expected.defaultPort,
        urlSchemes: expected.urlSchemes,
        fileExtensions: expected.fileExtensions,
        capabilities: {
          schemas: expected.schemas,
          multipleDatabases: expected.multipleDatabases,
          transactionalDdl: expected.transactionalDdl,
          returning: expected.returning,
          ...('transactions' in expected
            ? { transactions: expected.transactions, rowEdits: expected.rowEdits }
            : {}),
        },
      });
    }
  });

  // WP 5.5 (2.46.0): the capabilities ClickHouse needs are absent from every other engine, so each keeps transactions,
  // row edits and every structure change, as before.
  test('declares no limit on transactions, row edits or structure changes for the other engines', async ({
    core,
  }) => {
    for (const driver of await core.drivers.list())
      if (driver.engine !== 'clickhouse')
        for (const key of [
          'transactions',
          'rowEdits',
          'structureChanges',
          'structureOperations',
          'alterColumnParts',
        ])
          expect(driver.capabilities, `${driver.engine} ${key}`).not.toHaveProperty(key);
  });

  test('offers the connection fields each engine needs', async ({ core }) => {
    const keys = Object.fromEntries(
      (await core.drivers.list()).map((d) => [d.engine, d.fields.map((f) => f.key)]),
    );
    for (const engine of ['postgres', 'cockroachdb', 'redshift'])
      expect(keys[engine], engine).toEqual(
        expect.arrayContaining(['host', 'port', 'database', 'user', 'password']),
      );
    expect(keys['mysql']).toEqual(expect.arrayContaining(['host', 'port', 'user', 'password', 'socketPath']));
    expect(keys['sqlite']).toEqual(expect.arrayContaining(['file']));
    expect(keys['sqlite']).not.toContain('host');
    expect(keys['libsql']).toEqual(expect.arrayContaining(['host', 'port', 'password', 'database']));
    expect(keys['libsql']).not.toContain('file');
    expect(keys['duckdb']).toEqual(['file', 'options.create']);
    expect(keys['sqlserver']).toEqual(
      expect.arrayContaining(['host', 'port', 'user', 'password', 'database', 'options.strictEncryption']),
    );
    expect(keys['sqlserver']).not.toContain('socketPath');
    expect(keys['clickhouse']).toEqual(['host', 'port', 'user', 'password', 'database', 'options.settings']);
  });

  test('takes a data file or a duckdb:// URL for DuckDB, never for SQLite', async ({ core }) => {
    expect((await core.connections.parseUrl({ url: '/x/orders.parquet' })).draft).toMatchObject({
      engine: 'duckdb',
      file: '/x/orders.parquet',
    });
    expect((await core.connections.parseUrl({ url: 'duckdb:///x/shop.duckdb' })).draft).toMatchObject({
      engine: 'duckdb',
      file: '/x/shop.duckdb',
    });
    expect((await core.connections.parseUrl({ url: '/x/app.db' })).draft).toMatchObject({ engine: 'sqlite' });
  });

  test('parses cockroachdb:// and redshift:// URLs into their engines, Redshift verifying TLS by default', async ({
    core,
  }) => {
    expect(
      (
        await core.connections.parseUrl({
          url: 'cockroachdb://suite@127.0.0.1:36257/defaultdb?sslmode=require',
        })
      ).draft,
    ).toMatchObject({
      engine: 'cockroachdb',
      host: '127.0.0.1',
      port: 36257,
      user: 'suite',
      database: 'defaultdb',
      ssl: { mode: 'require' },
    });
    expect((await core.connections.parseUrl({ url: 'redshift://h.example.test/dev' })).draft).toMatchObject({
      engine: 'redshift',
      host: 'h.example.test',
      port: 5439,
      database: 'dev',
      ssl: { mode: 'verify-full' },
    });
  });

  test('parses a libsql:// URL into a libSQL draft, its token into the secrets only', async ({ core }) => {
    const { draft } = await core.connections.parseUrl({
      url: 'libsql://h.example.test:8080?tls=0&authToken=t0k',
    });
    expect(draft).toMatchObject({
      engine: 'libsql',
      host: 'h.example.test',
      port: 8080,
      ssl: { mode: 'disable' },
      secrets: { dbPassword: 't0k' },
    });
    expect(JSON.stringify({ ...draft, secrets: undefined })).not.toContain('t0k');
  });

  test('parses mssql:// and sqlserver:// URLs into SQL Server drafts, the password into the secrets only', async ({
    core,
  }) => {
    expect((await core.connections.parseUrl({ url: 'mssql://u@h/db' })).draft).toMatchObject({
      engine: 'sqlserver',
      host: 'h',
      port: 1433,
      user: 'u',
      database: 'db',
      ssl: { mode: 'verify-full' },
    });
    const { draft } = await core.connections.parseUrl({
      url: 'sqlserver://h.example.test:14330;databaseName=shop;user=sa;password=pw-7c2e91;trustServerCertificate=true',
    });
    expect(draft).toMatchObject({
      engine: 'sqlserver',
      host: 'h.example.test',
      port: 14330,
      user: 'sa',
      database: 'shop',
      ssl: { mode: 'require' },
      secrets: { dbPassword: 'pw-7c2e91' },
    });
    expect(JSON.stringify({ ...draft, secrets: undefined })).not.toContain('pw-7c2e91');
  });

  test('parses clickhouse:// and ch:// URLs into a ClickHouse draft, verifying TLS unless secure=false', async ({
    core,
  }) => {
    for (const scheme of ['clickhouse', 'ch'])
      expect((await core.connections.parseUrl({ url: `${scheme}://u@h/db` })).draft, scheme).toMatchObject({
        engine: 'clickhouse',
        host: 'h',
        port: null,
        user: 'u',
        database: 'db',
        ssl: { mode: 'verify-full' },
      });
    const { draft } = await core.connections.parseUrl({
      url: 'clickhouse://suite:pw@127.0.0.1:38123/default?secure=false&max_threads=4',
    });
    expect(draft).toMatchObject({
      engine: 'clickhouse',
      port: 38123,
      ssl: { mode: 'disable' },
      options: { settings: 'max_threads=4' },
      secrets: { dbPassword: 'pw' },
    });
    expect(JSON.stringify({ ...draft, secrets: undefined })).not.toContain('pw');
  });

  test('lists an external driver with its source', async (ctx) => {
    const core = await withExternalDrivers(ctx);
    const csv = (await core.drivers.list()).find((d) => d.engine === 'csv');
    expect(csv).toMatchObject({ external: { driverId: 'csv-files', version: '0.1.0' } });
    expect(csv?.unavailable).toBeUndefined();
    expect(csv?.capabilities.backup).toBeNull();
  });

  test('lists an unavailable driver with its reason, and refuses to connect it with UNSUPPORTED', async (ctx) => {
    const core = await withExternalDrivers(ctx);
    const legacy = (await core.drivers.list()).find((d) => d.engine === 'legacy-x');
    expect(legacy?.unavailable).toMatchObject({
      reason: 'protocol',
      message: expect.any(String) as string,
    });
    const saved = await core.connections.save({ draft: fileDraft('legacy-x') });
    await expect(core.connections.open({ id: saved.id })).rejects.toMatchObject({ code: 'UNSUPPORTED' });
  });
});
