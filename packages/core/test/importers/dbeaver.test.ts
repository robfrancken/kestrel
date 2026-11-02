import { writeFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { parseKey } from '#core/importers/common';
import { dbeaver } from '#core/importers/dbeaver';
import { fixture, tempDir } from './helpers';

const read = (file = fixture('dbeaver', 'data-sources.json')) =>
  dbeaver.read(file, { includeSecrets: false });
const byName = async (name: string) => (await read()).candidates.find((c) => c.name === name);

describe('DBeaver importer', () => {
  it('reads every connection in data-sources.json', async () => {
    const { candidates } = await read();
    expect(candidates.map((c) => c.name)).toEqual([
      'Warehouse',
      'Shop over SSH',
      'Legacy Maria',
      'Notes file',
      'ERP',
    ]);
  });

  it('maps a typical connection with its nested folder and connection type', async () => {
    const warehouse = await byName('Warehouse');
    expect(warehouse?.draft).toMatchObject({
      engine: 'postgres',
      host: 'warehouse.example.com',
      port: 5433,
      database: 'dwh',
      environment: 'production',
      secretPolicy: { dbPassword: 'ask' },
    });
    expect(parseKey(warehouse?.key ?? '')).toEqual({
      source: 'dbeaver',
      folders: ['Prod', 'EU'],
      id: 'postgres-jdbc-1',
    });
  });

  it('maps the PostgreSQL SSL handler', async () => {
    expect((await byName('Warehouse'))?.draft.ssl).toEqual({
      mode: 'verify-full',
      caFile: '/certs/root.crt',
      certFile: '/certs/client.crt',
      keyFile: '/certs/client.key',
    });
  });

  it('maps the SSH tunnel handler', async () => {
    const shop = await byName('Shop over SSH');
    expect(shop?.draft).toMatchObject({
      engine: 'mysql',
      environment: 'development',
      ssh: {
        hops: [
          {
            alias: null,
            host: 'bastion.example.com',
            port: 22,
            user: null,
            auth: 'key',
            keyFile: '/home/me/.ssh/id_rsa',
          },
        ],
      },
    });
  });

  it('warns that the user name lives with the encrypted credentials when they are not imported', async () => {
    expect((await byName('Shop over SSH'))?.warnings.join(' ')).toMatch(/user name/i);
  });

  it('maps MariaDB through the MySQL provider, a plain user name and bootstrap settings as a warning', async () => {
    const legacy = await byName('Legacy Maria');
    expect(legacy?.draft).toMatchObject({ engine: 'mariadb', user: 'reader', environment: 'testing' });
    expect(legacy?.warnings.join(' ')).toMatch(/bootstrap/i);
  });

  it('maps a SQLite file', async () => {
    expect((await byName('Notes file'))?.draft).toMatchObject({
      engine: 'sqlite',
      file: '/home/me/notes.db',
      host: null,
      secretPolicy: {},
    });
  });

  it('shows an unsupported engine, not importable', async () => {
    const erp = await byName('ERP');
    expect(erp).toMatchObject({ engine: 'oracle', supported: false });
    expect(erp?.warnings[0]).toMatch(/not supported/);
  });

  // WP 5.3 plan Q17: SQL Server connections are importable, and a JDBC URL's `;databaseName=` names the database.
  it('maps a SQL Server connection configured by its JDBC URL, importable', async () => {
    const file = path.join(tempDir(), 'data-sources.json');
    writeFileSync(
      file,
      JSON.stringify({
        connections: {
          'mssql-1': {
            provider: 'sqlserver',
            driver: 'mssql_jdbc_ms_new',
            name: 'Orders',
            configuration: {
              url: 'jdbc:sqlserver://mssql.example.com:1433;databaseName=orders;encrypt=true',
              user: 'sa',
            },
          },
          'mssql-2': {
            provider: 'sqlserver',
            driver: 'mssql_jdbc_ms_new',
            name: 'Billing',
            configuration: { url: 'jdbc:sqlserver://billing.example.com;encrypt=true;DATABASE=billing' },
          },
          // Review of #452, item 1: a trusted server certificate, in the URL or as a driver property, is Require.
          'mssql-3': {
            provider: 'sqlserver',
            driver: 'mssql_jdbc_ms_new',
            name: 'Local',
            configuration: { url: 'jdbc:sqlserver://localhost:1433;trustServerCertificate=true' },
          },
          'mssql-4': {
            provider: 'sqlserver',
            driver: 'mssql_jdbc_ms_new',
            name: 'Trusted',
            configuration: {
              host: 'localhost',
              port: '1433',
              properties: { trustServerCertificate: 'true' },
            },
          },
        },
      }),
    );
    const [orders, billing, local, trusted] = (await read(file)).candidates;
    expect(orders).toMatchObject({ engine: 'sqlserver', supported: true, warnings: [] });
    expect(orders?.draft).toMatchObject({
      host: 'mssql.example.com',
      port: 1433,
      database: 'orders',
      user: 'sa',
    });
    expect(billing?.draft).toMatchObject({ host: 'billing.example.com', port: null, database: 'billing' });
    expect(orders?.draft.ssl.mode).toBe('verify-full');
    expect(local?.draft.ssl.mode).toBe('require');
    expect(trusted?.draft.ssl.mode).toBe('require');
  });

  it('rejects malformed JSON and a file without connections with INVALID_INPUT', async () => {
    await expect(read(fixture('dbeaver', 'malformed.txt'))).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    const file = path.join(tempDir(), 'data-sources.json');
    writeFileSync(file, '{"hello": 1}');
    await expect(read(file)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  it('turns a connection without a configuration into a warning, not a crash', async () => {
    const file = path.join(tempDir(), 'data-sources.json');
    writeFileSync(file, JSON.stringify({ connections: { odd: { provider: 'postgresql', name: 'Odd' } } }));
    const [odd] = (await read(file)).candidates;
    expect(odd?.draft).toMatchObject({ engine: 'postgres', host: null, port: null });
  });
});
