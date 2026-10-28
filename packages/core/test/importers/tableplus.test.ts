import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { parseKey } from '#core/importers/common';
import { tableplus } from '#core/importers/tableplus';
import { fixture, place, tempDir } from './helpers';

const read = (file = fixture('tableplus', 'Connections.plist')) =>
  tableplus.read(file, { includeSecrets: false });

describe('TablePlus importer', () => {
  it('reads every connection dict and skips entries that are not connections', async () => {
    const { candidates } = await read();
    expect(candidates.map((c) => c.name)).toEqual([
      'Analytics',
      'Orders over SSH',
      'Billing TLS',
      'Local file',
      'Cache',
    ]);
    expect(new Set(candidates.map((c) => c.key)).size).toBe(5);
  });

  it('maps a typical connection: engine, host, port, user, database, colour, environment and group', async () => {
    const [analytics] = (await read()).candidates;
    expect(analytics).toMatchObject({ engine: 'postgres', supported: true, secretsIncluded: false });
    expect(analytics?.draft).toMatchObject({
      name: 'Analytics',
      engine: 'postgres',
      groupId: null,
      host: 'analytics.example.com',
      port: 5432,
      user: 'analyst',
      database: 'events',
      file: null,
      color: '#E5484D',
      environment: 'production',
      ssh: null,
      ssl: { mode: 'prefer', caFile: null, certFile: null, keyFile: null },
      secretPolicy: { dbPassword: 'ask' },
    });
    expect(analytics?.draft.secrets).toBeUndefined();
    expect(parseKey(analytics?.key ?? '')).toEqual({
      source: 'tableplus',
      folders: ['Production'],
      id: 'A1B2C3D4-0001',
    });
  });

  it('maps SSH with a private key, and asks for nothing it cannot read', async () => {
    const orders = (await read()).candidates[1];
    expect(orders?.draft).toMatchObject({
      engine: 'mysql',
      environment: 'staging',
      ssh: {
        hops: [
          {
            alias: null,
            host: 'bastion.example.com',
            port: 2222,
            user: 'deploy',
            auth: 'key',
            keyFile: '/Users/me/.ssh/id_ed25519',
          },
        ],
      },
    });
  });

  it('maps the TLS mode and its key, certificate and CA files', async () => {
    const billing = (await read()).candidates[2];
    expect(billing?.draft).toMatchObject({
      engine: 'mariadb',
      environment: 'testing',
      ssl: {
        mode: 'verify-full',
        keyFile: '/certs/client.key',
        certFile: '/certs/client.crt',
        caFile: '/certs/ca.pem',
      },
    });
  });

  it('maps SQLite to a file connection without a password', async () => {
    const local = (await read()).candidates[3];
    expect(local?.draft).toMatchObject({
      engine: 'sqlite',
      file: '/Users/me/data/app.sqlite',
      host: null,
      environment: 'local',
      secretPolicy: {},
    });
  });

  it('shows an unsupported engine as a candidate that cannot be imported, with the reason', async () => {
    const cache = (await read()).candidates[4];
    expect(cache).toMatchObject({ engine: 'redis', supported: false });
    expect(cache?.warnings[0]).toMatch(/Redis.*not supported/);
  });

  it('reads the groups file next to the connections file, and works without it', async () => {
    const dir = tempDir();
    const file = place(fixture('tableplus', 'Connections.plist'), path.join(dir, 'Connections.plist'));
    const [analytics] = (await read(file)).candidates;
    expect(parseKey(analytics?.key ?? '').folders).toEqual([]);
    expect(analytics?.warnings).toEqual([]);
  });

  it('reads the same format stored as JSON (TablePlus for Windows)', async () => {
    const dir = tempDir();
    const file = path.join(dir, 'Connections.json');
    const json = JSON.stringify([
      { ID: 'w1', ConnectionName: 'Win PG', Driver: 'PostgreSQL', DatabaseHost: 'h', DatabasePort: '5432' },
    ]);
    writeFileSync(file, json);
    const [win] = (await read(file)).candidates;
    expect(win?.draft).toMatchObject({ name: 'Win PG', engine: 'postgres', host: 'h', port: 5432 });
  });

  // WP 5.3 plan Q17: SQL Server connections are importable.
  it('maps a SQL Server connection, importable', async () => {
    const file = path.join(tempDir(), 'Connections.json');
    const json = JSON.stringify([
      {
        ID: 'm1',
        ConnectionName: 'Orders',
        Driver: 'SQLServer',
        DatabaseHost: 'mssql.example.com',
        DatabasePort: '1433',
        DatabaseUser: 'sa',
        DatabaseName: 'orders',
        tLSMode: 4,
      },
    ]);
    writeFileSync(file, json);
    const [orders] = (await read(file)).candidates;
    expect(orders).toMatchObject({ engine: 'sqlserver', supported: true, warnings: [] });
    expect(orders?.draft).toMatchObject({
      host: 'mssql.example.com',
      port: 1433,
      user: 'sa',
      database: 'orders',
      ssl: { mode: 'verify-full' },
    });
    // Review of #452, item 1: without a TLS mode, verify-full.
    const bare = path.join(tempDir(), 'Connections.json');
    writeFileSync(
      bare,
      JSON.stringify([{ ID: 'm2', ConnectionName: 'Bare', Driver: 'SQLServer', DatabaseHost: 'h' }]),
    );
    expect((await read(bare)).candidates[0]?.draft.ssl.mode).toBe('verify-full');
  });

  it('rejects a malformed file or one that is not a connection list with INVALID_INPUT', async () => {
    await expect(read(fixture('tableplus', 'malformed.plist'))).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    await expect(read(fixture('tableplus', 'not-a-list.plist'))).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });

  it('rejects a missing file with NOT_FOUND', async () => {
    await expect(read(path.join(tempDir(), 'nope.plist'))).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('never modifies the source file', async () => {
    const file = fixture('tableplus', 'Connections.plist');
    const before = readFileSync(file);
    await read(file);
    expect(readFileSync(file).equals(before)).toBe(true);
  });
});
