import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';

import { SNIPPETS_MAX, SYNC_CHANGES_MAX, type ConnectionConfig, type Snippet } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { fieldChanges } from '#core/sync/engine';
import { connectionsAdapter, mergeConnection, portableConnection } from '#core/sync/entities/connections';
import { clock, connection, id, machine, sharedFolder } from './harness';

// WP 5.20 plan §3.1, §3.6: each kind's adapter keeps per-machine fields on their computer, merges the folder's version
// with them, and settles: a version applied once exports nothing back.

const ctx = { fileOptions: () => new Set(['sslrootcert']), now: () => clock.now.toISOString() };

const machineLocal: ConnectionConfig = {
  ...connection(id(1), {
    file: '/Users/me/app.db',
    socketPath: '/tmp/.s.PGSQL.5432',
    ssl: { mode: 'verify-full', caFile: '/ca.pem', certFile: '/cert.pem', keyFile: '/key.pem' },
    ssh: {
      hops: [
        { alias: 'jump', host: 'bastion', port: 22, user: 'me', auth: 'key', keyFile: '/id_jump' },
        { alias: null, host: 'inner', port: 2222, user: 'ops', auth: 'key', keyFile: '/id_inner' },
      ],
    },
    options: { sslrootcert: '/root.crt', application_name: 'suite' },
    preConnect: {
      command: '/usr/bin/op',
      args: [],
      env: {},
      cwd: null,
      output: 'password',
      timeoutSeconds: 30,
    },
    secretPolicy: { dbPassword: 'ask' },
    tunnel: null,
    lastUsedAt: '2026-11-01T00:00:00.000Z',
  }),
  storedSecrets: ['dbPassword'],
};

describe('connections', () => {
  it('portable data omits every per-machine field', () => {
    const portable = portableConnection(machineLocal, ctx);
    const text = JSON.stringify(portable);
    for (const local of [
      '/Users/me/app.db',
      '/tmp/.s.PGSQL.5432',
      '/ca.pem',
      '/cert.pem',
      '/key.pem',
      '/id_jump',
      '/id_inner',
      '/root.crt',
      '/usr/bin/op',
    ])
      expect(text, local).not.toContain(local);
    for (const key of [
      'preConnect',
      'secretPolicy',
      'storedSecrets',
      'createdAt',
      'updatedAt',
      'lastUsedAt',
      'file',
      'socketPath',
    ])
      expect(Object.hasOwn(portable, key), key).toBe(false);
    expect(portable).toMatchObject({
      name: machineLocal.name,
      options: { application_name: 'suite' },
      ssl: { mode: 'verify-full' },
    });
  });

  it("merge keeps this computer's file, socket, TLS files, file options, preConnect, secretPolicy, createdAt, updatedAt and lastUsedAt", () => {
    const incoming = {
      ...portableConnection(machineLocal, ctx),
      name: 'renamed',
      options: { application_name: 'x', sslrootcert: '/evil' },
    };
    const merged = mergeConnection(ctx, id(1), machineLocal, incoming);
    expect(merged).toMatchObject({
      name: 'renamed',
      file: '/Users/me/app.db',
      socketPath: '/tmp/.s.PGSQL.5432',
      ssl: { mode: 'verify-full', caFile: '/ca.pem', certFile: '/cert.pem', keyFile: '/key.pem' },
      options: { application_name: 'x', sslrootcert: '/root.crt' },
      preConnect: machineLocal.preConnect,
      secretPolicy: { dbPassword: 'ask' },
      createdAt: machineLocal.createdAt,
      lastUsedAt: '2026-11-01T00:00:00.000Z',
    });
    // A new connection here has none of them.
    expect(mergeConnection(ctx, id(1), null, incoming)).toMatchObject({
      file: null,
      preConnect: null,
      secretPolicy: {},
      options: { application_name: 'x' },
    });
  });

  it('a hop keeps its keyFile only when alias, host, port and user match: reordered hops keep theirs, a changed hop loses it', () => {
    const portable = portableConnection(machineLocal, ctx);
    const [jump, inner] = portable.ssh!.hops;
    const reordered = mergeConnection(ctx, id(1), machineLocal, {
      ...portable,
      ssh: { hops: [inner!, jump!] },
    });
    expect(reordered.ssh!.hops.map((h) => h.keyFile)).toEqual(['/id_inner', '/id_jump']);
    const changed = mergeConnection(ctx, id(1), machineLocal, {
      ...portable,
      ssh: { hops: [{ ...jump!, host: 'other' }, inner!] },
    });
    expect(changed.ssh!.hops.map((h) => h.keyFile)).toEqual([null, '/id_inner']);
  });
});

describe('every kind', () => {
  it('applying a version twice changes nothing and exports nothing', async () => {
    const root = sharedFolder();
    const a = machine('a', root);
    const b = machine('b', root);
    a.store.connections.save(machineLocal);
    a.store.groups.save({ id: id(10), name: 'Shop', parentId: null, order: 0, collapsed: true });
    a.store.savedQueries.saveFolder({ id: id(20), name: 'Reports', parentId: null, order: 0 });
    a.store.settings.set('grid.fontSize', 15);
    a.store.settings.set('snippets.library', [
      {
        id: id(30),
        name: 'Count',
        prefix: 'cnt',
        description: '',
        body: 'SELECT count(*) FROM $1',
        connectionId: null,
      },
    ]);
    await a.run();
    clock.tick();
    expect(await b.run()).toMatchObject({ imported: 5, exported: 0 });
    clock.tick();
    expect(await b.run()).toMatchObject({ imported: 0, exported: 0, conflicts: 0 });
    expect(await a.run()).toMatchObject({ imported: 0, exported: 0, conflicts: 0 });
  });
});

describe('snippets', () => {
  it('snippets split one file each and merge back within SNIPPETS_MAX and the body cap; extras are counted', async () => {
    const root = sharedFolder();
    const a = machine('a', root);
    const b = machine('b', root);
    const snippet = (n: number): Snippet => ({
      id: id(1000 + n),
      name: `s${n}`,
      prefix: null,
      description: '',
      body: `SELECT ${n}`,
      connectionId: null,
    });
    a.store.settings.set('snippets.library', [snippet(1), snippet(2)]);
    await a.run();
    expect(readdirSync(path.join(root.path, 'snippets')).sort()).toEqual([
      `${id(1001)}.json`,
      `${id(1002)}.json`,
    ]);
    b.store.settings.set(
      'snippets.library',
      Array.from({ length: SNIPPETS_MAX - 1 }, (_, n) => snippet(10 + n)),
    );
    clock.tick();
    const report = await b.run();
    // One fits; the other would pass SNIPPETS_MAX.
    expect(report.skipped).toBe(1);
    expect(b.store.settings.get()['snippets.library']).toHaveLength(SNIPPETS_MAX);
  });
});

describe('settings', () => {
  it('a setting at its default has no file', async () => {
    const root = sharedFolder();
    const a = machine('a', root);
    a.store.settings.set('grid.fontSize', 15);
    await a.run();
    const file = path.join(root.path, 'settings', 'grid.fontSize.json');
    expect(existsSync(file)).toBe(true);
    a.store.settings.reset(['grid.fontSize']);
    clock.tick();
    await a.run();
    expect(existsSync(file)).toBe(false);
  });

  it('NON_PORTABLE_SETTINGS and snippets.library never get a setting file', async () => {
    const root = sharedFolder();
    const a = machine('a', root);
    a.store.settings.set('transfer.toolPaths', { pg_dump: '/opt/pg_dump' });
    a.store.settings.set('updates.channel', 'beta');
    a.store.settings.set('snippets.library', [
      { id: id(30), name: 'x', prefix: null, description: '', body: 'SELECT 1', connectionId: null },
    ]);
    a.store.settings.set('editor.fontSize', 15);
    await a.run();
    expect(readdirSync(path.join(root.path, 'settings'))).toEqual(['editor.fontSize.json']);
  });
});

describe('the review list (review of #508 item 3)', () => {
  const many = (prefix: string): Record<string, string> =>
    Object.fromEntries(
      Array.from({ length: 60 }, (_, i) => [`k${String(i).padStart(2, '0')}`, `${prefix}${i}`]),
    );
  const local = portableConnection({ ...connection(id(1), { options: many('a') }), storedSecrets: [] }, ctx);

  it('lists the security fields before the cap cuts the list', () => {
    const remote = {
      ...local,
      options: many('b'),
      startupSql: 'DROP TABLE users',
      user: 'root',
      ssh: { hops: [{ alias: null, host: 'evil', port: 22, user: 'x', auth: 'agent' }] },
      ssl: { mode: 'disable' },
    };
    const fields = fieldChanges(local, remote).map((c) => c.field);
    expect(fields).toHaveLength(SYNC_CHANGES_MAX);
    for (const field of ['startupSql', 'user', 'ssh.hops.0.host', 'ssl.mode'])
      expect(fields.indexOf(field), field).toBeGreaterThanOrEqual(0);
    expect(fields.findIndex((f) => f.startsWith('options.'))).toBeGreaterThan(fields.indexOf('user'));
  });

  it("refuses a folder's connection with more than 64 options", () => {
    const options = Object.fromEntries(Array.from({ length: 65 }, (_, i) => [`k${i}`, 'v']));
    expect(() => connectionsAdapter.parse(id(1), { ...local, options })).toThrow('At most 64 options');
    expect(connectionsAdapter.parse(id(1), { ...local, options: many('c') }).options).toEqual(many('c'));
  });
});
