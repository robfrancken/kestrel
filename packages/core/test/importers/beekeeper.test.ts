import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';

import { beekeeper } from '#core/importers/beekeeper';
import { parseKey } from '#core/importers/common';
import { beekeeperDb, fixture, tempDir } from './helpers';

const read = (file = beekeeperDb()) => beekeeper.read(file, { includeSecrets: false });
const byId = async (id: string) => (await read()).candidates.find((c) => parseKey(c.key).id === id);

describe('Beekeeper Studio importer', () => {
  it('reads every saved connection', async () => {
    const { candidates } = await read();
    expect(candidates).toHaveLength(6);
  });

  it('maps a typical connection with its folder and label colour', async () => {
    const replica = await byId('1');
    expect(replica?.draft).toMatchObject({
      name: 'Reporting replica',
      engine: 'postgres',
      host: 'replica.example.com',
      port: 5432,
      user: 'report',
      database: 'reporting',
      environment: 'development',
      color: '#30A46C',
      secretPolicy: { dbPassword: 'ask' },
    });
    expect(parseKey(replica?.key ?? '').folders).toEqual(['Reporting']);
  });

  it('maps SSH with a bastion host as a jump hop', async () => {
    const app = await byId('2');
    expect(app?.draft.ssh).toEqual({
      hops: [
        { alias: null, host: 'jump.example.com', port: null, user: 'ops', auth: 'auto', keyFile: null },
        {
          alias: null,
          host: 'db-gw.internal',
          port: 22,
          user: 'ops',
          auth: 'key',
          keyFile: '/home/me/.ssh/id_ed25519',
        },
      ],
    });
  });

  it('maps TLS files and read-only mode', async () => {
    const maria = await byId('3');
    expect(maria?.draft).toMatchObject({
      engine: 'mariadb',
      safeMode: 'readOnly',
      ssl: {
        mode: 'verify-full',
        caFile: '/certs/ca.pem',
        certFile: '/certs/client.crt',
        keyFile: '/certs/client.key',
      },
    });
  });

  it('maps SQLite', async () => {
    expect((await byId('4'))?.draft).toMatchObject({
      engine: 'sqlite',
      file: '/home/me/scratch.db',
      host: null,
    });
  });

  it('shows an unsupported engine, not importable', async () => {
    const bq = await byId('5');
    expect(bq).toMatchObject({ supported: false, engine: 'bigquery' });
    expect(bq?.warnings[0]).toMatch(/not supported/);
  });

  // WP 5.3 plan Q17: SQL Server connections are importable.
  it('maps a SQL Server connection, importable', async () => {
    const file = beekeeperDb();
    const db = new Database(file);
    db.exec(
      "INSERT INTO saved_connection (id, name, connectionType, host, port, username, defaultDatabase, ssl, sslRejectUnauthorized) VALUES (7, 'Orders', 'sqlserver', 'mssql.example.com', 1433, 'sa', 'orders', 1, 0)",
    );
    db.close();
    const orders = (await read(file)).candidates.find((c) => parseKey(c.key).id === '7');
    expect(orders).toMatchObject({ engine: 'sqlserver', supported: true, warnings: [] });
    expect(orders?.draft).toMatchObject({
      host: 'mssql.example.com',
      port: 1433,
      user: 'sa',
      database: 'orders',
      ssl: { mode: 'require' },
      secretPolicy: { dbPassword: 'ask' },
    });
  });

  // Review of #452, item 1: Beekeeper's "Trust server certificate" encrypts without checking it.
  it("maps SQL Server's trusted server certificate to Require", async () => {
    const file = beekeeperDb();
    const db = new Database(file);
    db.exec('ALTER TABLE saved_connection ADD COLUMN trustServerCertificate BOOLEAN DEFAULT 0');
    db.exec(
      "INSERT INTO saved_connection (id, name, connectionType, host, port, username, ssl, trustServerCertificate) VALUES (8, 'Local', 'sqlserver', 'localhost', 1433, 'sa', 1, 1)",
    );
    db.close();
    const local = (await read(file)).candidates.find((c) => parseKey(c.key).id === '8');
    expect(local?.draft.ssl.mode).toBe('require');
  });

  it('names an unnamed connection after its host and asks for an SSH password', async () => {
    const unnamed = await byId('6');
    expect(unnamed?.name).toBe('localhost');
    expect(unnamed?.draft.ssh?.hops[0]).toMatchObject({ host: 'box.example.com', auth: 'password' });
    expect(unnamed?.draft.secretPolicy).toEqual({ dbPassword: 'ask', 'sshPassword:0': 'ask' });
  });

  it('works without the folder table and column of older versions', async () => {
    const file = path.join(tempDir(), 'old.db');
    const db = new Database(file);
    db.exec(
      "CREATE TABLE saved_connection (id INTEGER PRIMARY KEY, name VARCHAR, connectionType VARCHAR, host VARCHAR, port INTEGER); INSERT INTO saved_connection VALUES (1, 'Old', 'postgresql', 'h', 5432);",
    );
    db.close();
    const [old] = (await read(file)).candidates;
    expect(old?.draft).toMatchObject({ name: 'Old', engine: 'postgres', host: 'h', port: 5432, ssh: null });
  });

  it('rejects a file that is not a Beekeeper database with INVALID_INPUT', async () => {
    await expect(read(fixture('beekeeper', 'malformed.db'))).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    const file = path.join(tempDir(), 'empty.db');
    new Database(file).close();
    await expect(read(file)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  it('reads a WAL-mode database without creating files next to it', async () => {
    const file = beekeeperDb();
    const db = new Database(file);
    db.pragma('journal_mode = WAL');
    db.close();
    const before = readdirSync(path.dirname(file)).sort();
    expect((await read(file)).candidates).toHaveLength(6);
    expect(readdirSync(path.dirname(file)).sort()).toEqual(before);
  });

  it('sees rows Beekeeper has written to the WAL but not yet checkpointed', async () => {
    const file = beekeeperDb();
    const writer = new Database(file);
    writer.pragma('journal_mode = WAL');
    writer.pragma('wal_autocheckpoint = 0');
    writer.exec(
      "INSERT INTO saved_connection (id, name, connectionType, host) VALUES (7, 'Fresh', 'postgresql', 'h')",
    );
    try {
      const names = (await read(file)).candidates.map((c) => c.name);
      expect(names).toContain('Fresh');
    } finally {
      writer.close();
    }
  });

  it('opens the database read-only and leaves it untouched', async () => {
    const file = beekeeperDb();
    const before = readFileSync(file);
    await read(file);
    expect(readFileSync(file).equals(before)).toBe(true);
  });
});
