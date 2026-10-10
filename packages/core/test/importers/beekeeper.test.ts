import { readFileSync } from 'node:fs';
import path from 'node:path';

import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';

import { beekeeper } from '../../src/importers/beekeeper';
import { parseKey } from '../../src/importers/common';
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

  it('opens the database read-only and leaves it untouched', async () => {
    const file = beekeeperDb();
    const before = readFileSync(file);
    await read(file);
    expect(readFileSync(file).equals(before)).toBe(true);
  });
});
