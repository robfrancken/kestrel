import { expect } from 'vitest';

import { contract } from './_harness';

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

contract('drivers', ({ test }) => {
  test('lists the nine built-in engines', async ({ core }) => {
    const drivers = await core.drivers.list();
    expect(drivers.map((d) => d.engine).sort()).toEqual([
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
        },
      });
    }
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
});
