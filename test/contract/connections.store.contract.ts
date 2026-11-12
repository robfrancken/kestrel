import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { ConnectionDraft, PreConnectCommand } from '@suite/contracts';
import { afterAll, expect } from 'vitest';

import { contract } from './_harness';

// connections.* stored-config methods (spec 02 §5.4). Owner: WP 1.7. Cases that store a secret need the core's
// SecretBroker.encrypt (WP 1.6) and run on the mock only until it lands.

const draft = (extra: Partial<ConnectionDraft> = {}): ConnectionDraft => ({
  name: 'Contract',
  engine: 'postgres',
  groupId: null,
  color: null,
  environment: 'development',
  safeMode: 'default',
  host: 'localhost',
  port: 5432,
  socketPath: null,
  database: 'app',
  user: 'me',
  file: null,
  ssl: { mode: 'prefer', caFile: null, certFile: null, keyFile: null },
  ssh: null,
  options: {},
  secretPolicy: {},
  ...extra,
});

const PASSWORD = 'contract-plaintext-password';

const PRE_CONNECT: PreConnectCommand = {
  command: process.execPath,
  args: ['-e', 'process.exit(0)'],
  env: {},
  cwd: null,
  output: 'none',
  timeoutSeconds: 30,
};
const STARTUP_SQL = 'SET search_path TO app;\nSELECT 1';

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const tempFile = (name: string): string => {
  const dir = mkdtempSync(path.join(tmpdir(), 'suite-contract-startup-'));
  dirs.push(dir);
  return path.join(dir, name);
};

contract('connections.store', ({ test }) => {
  test('saves a new connection, then gets, lists and updates it', async ({ core }) => {
    const saved = await core.connections.save({ draft: draft() });
    expect(saved).toMatchObject({
      name: 'Contract',
      engine: 'postgres',
      storedSecrets: [],
      lastUsedAt: null,
    });
    expect(await core.connections.get({ id: saved.id })).toEqual(saved);
    expect((await core.connections.list()).connections.map((c) => c.id)).toContain(saved.id);
    const updated = await core.connections.save({ draft: { ...draft({ name: 'Renamed' }), id: saved.id } });
    expect(updated).toMatchObject({
      id: saved.id,
      name: 'Renamed',
      createdAt: saved.createdAt,
      order: saved.order,
    });
  });

  test('rejects an unknown id or engine', async ({ core }) => {
    await expect(core.connections.save({ draft: { ...draft(), id: 'no-such-id' } })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(core.connections.save({ draft: draft({ engine: 'oracle' }) })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    await expect(core.connections.get({ id: 'no-such-id' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  test('stores secrets write-only: storedSecrets lists them, no response contains them, null deletes one', async ({
    core,
  }) => {
    const saved = await core.connections.save({
      draft: draft({ secrets: { dbPassword: PASSWORD, 'sshPassword:0': PASSWORD } }),
    });
    expect(saved.storedSecrets).toEqual(['dbPassword', 'sshPassword:0']);
    const responses = [saved, await core.connections.get({ id: saved.id }), await core.connections.list()];
    for (const response of responses) expect(JSON.stringify(response)).not.toContain(PASSWORD);
    const updated = await core.connections.save({
      draft: { ...draft({ secrets: { 'sshPassword:0': null } }), id: saved.id },
    });
    expect(updated.storedSecrets).toEqual(['dbPassword']);
  });

  test('duplicates with stored secrets, and deletes', async ({ core }) => {
    const saved = await core.connections.save({ draft: draft({ secrets: { dbPassword: PASSWORD } }) });
    const copy = await core.connections.duplicate({ id: saved.id });
    expect(copy.id).not.toBe(saved.id);
    expect(copy.name).toBe('Contract copy');
    expect(copy.storedSecrets).toEqual(['dbPassword']);
    await core.connections.delete({ id: saved.id });
    await expect(core.connections.get({ id: saved.id })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  test('duplicates a connection without secrets, deletes it, and moves one into a group', async ({
    core,
  }) => {
    const saved = await core.connections.save({ draft: draft() });
    const copy = await core.connections.duplicate({ id: saved.id });
    expect(copy).toMatchObject({ name: 'Contract copy', storedSecrets: [] });
    await core.connections.delete({ id: copy.id });
    await expect(core.connections.delete({ id: copy.id })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const group = await core.groups.save({
      group: { name: 'Contract group', parentId: null, order: 0, collapsed: false },
    });
    await core.connections.move({ items: [{ id: saved.id, groupId: group.id, order: 7 }] });
    expect(await core.connections.get({ id: saved.id })).toMatchObject({ groupId: group.id, order: 7 });
  });

  test('parses a connection URL through its driver', async ({ core }) => {
    const { draft: parsed } = await core.connections.parseUrl({
      url: 'postgres://me@db.example.com:6543/shop',
    });
    expect(parsed).toMatchObject({
      engine: 'postgres',
      host: 'db.example.com',
      port: 6543,
      database: 'shop',
    });
  });

  test('rejects a URL no driver handles', async ({ core }) => {
    await expect(core.connections.parseUrl({ url: 'gopher://x/y' })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });

  test('exports without secrets and imports what it exported under new ids', async ({
    core,
    target,
    chooseFiles,
  }) => {
    const filePath = path.join(tmpdir(), `suite-contract-${process.pid}-${Date.now()}.json`);
    const saved = await core.connections.save({ draft: draft({ name: 'Exported' }) });
    // The core writes only the save dialog's path and reads only the open dialog's file (ROB-99), chosen to import
    // connections from: a plain open dialog's file doesn't serve an import (ROB-121).
    const notChosen = { code: 'INVALID_INPUT', data: { reason: 'notChosen' } };
    if (target === 'core')
      await expect(core.connections.exportFile({ ids: [saved.id], filePath })).rejects.toMatchObject(
        notChosen,
      );
    await chooseFiles([filePath], 'write');
    expect(await core.connections.exportFile({ ids: [saved.id], filePath })).toEqual({ count: 1 });
    if (target === 'core') {
      await expect(core.connections.importFile({ filePath })).rejects.toMatchObject(notChosen);
      await chooseFiles([filePath], 'read');
      await expect(core.connections.importFile({ filePath })).rejects.toMatchObject(notChosen);
    }
    await chooseFiles([filePath], 'import');
    const { imported, skipped } = await core.connections.importFile({ filePath });
    expect(skipped).toEqual([]);
    expect(imported).toHaveLength(1);
    expect(imported[0]).not.toBe(saved.id);
    expect((await core.connections.get({ id: imported[0] ?? '' })).engine).toBe('postgres');
  });

  // Startup SQL and the pre-connect command (database 1.x §7.3): validated at save, never exported or imported.
  test('stores startup SQL and a pre-connect command, and returns them from get', async ({ core }) => {
    const saved = await core.connections.save({
      draft: draft({ startupSql: STARTUP_SQL, preConnect: PRE_CONNECT }),
    });
    expect(saved).toMatchObject({ startupSql: STARTUP_SQL, preConnect: PRE_CONNECT });
    expect(await core.connections.get({ id: saved.id })).toMatchObject({
      startupSql: STARTUP_SQL,
      preConnect: PRE_CONNECT,
    });
  });

  test('refuses startup SQL that does more than change session settings or read', async ({ core }) => {
    await expect(
      core.connections.save({ draft: draft({ startupSql: 'INSERT INTO t VALUES (1)' }) }),
    ).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { field: 'startupSql', problems: [expect.objectContaining({ statement: 1 })] },
    });
    await expect(
      core.connections.save({
        draft: draft({ engine: 'mysql', port: 3306, startupSql: 'SET GLOBAL x = 1' }),
      }),
    ).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { field: 'startupSql', problems: [expect.objectContaining({ statement: 1 })] },
    });
    expect((await core.connections.list()).connections.map((c) => c.startupSql)).not.toContain(
      'SET GLOBAL x = 1',
    );
  });

  test('refuses a pre-connect command the core finds invalid, naming the field', async ({ core, target }) => {
    // The mock checks the schema only; the core also applies the program and folder rules.
    if (target !== 'core') return;
    await expect(
      core.connections.save({ draft: draft({ preConnect: { ...PRE_CONNECT, command: 'bin/aws' } }) }),
    ).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: {
        field: 'preConnect.command',
        problems: [expect.objectContaining({ field: 'preConnect.command' })],
      },
    });
    expect((await core.connections.list()).connections.map((c) => c.preConnect?.command)).not.toContain(
      'bin/aws',
    );
  });

  test('leaves startup SQL and the pre-connect command out of an export', async ({
    core,
    target,
    chooseFiles,
  }) => {
    const filePath = tempFile('export.json');
    await chooseFiles([filePath], 'write');
    await chooseFiles([filePath], 'import');
    const saved = await core.connections.save({
      draft: draft({ startupSql: STARTUP_SQL, preConnect: PRE_CONNECT }),
    });
    await core.connections.exportFile({ ids: [saved.id], filePath });
    // The mock keeps files in memory; the core writes a real one.
    if (target === 'core') {
      const text = readFileSync(filePath, 'utf8');
      expect(text).not.toContain('startupSql');
      expect(text).not.toContain('preConnect');
    }
    const { imported } = await core.connections.importFile({ filePath });
    const copy = await core.connections.get({ id: imported[0] ?? '' });
    expect(copy.startupSql ?? null).toBeNull();
    expect(copy.preConnect ?? null).toBeNull();
  });

  test('stores neither field from an imported file that carries them', async ({
    core,
    target,
    chooseFiles,
  }) => {
    // Only the core reads a file written by hand; the mock reads back only what it exported itself.
    if (target !== 'core') return;
    const filePath = tempFile('crafted.json');
    await chooseFiles([filePath], 'import');
    writeFileSync(
      filePath,
      JSON.stringify({
        format: 'suite-connections',
        version: 1,
        groups: [],
        connections: [
          {
            ...draft({ name: 'Crafted', startupSql: STARTUP_SQL, preConnect: PRE_CONNECT }),
            id: 'x',
            order: 0,
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:00:00.000Z',
            lastUsedAt: null,
          },
        ],
      }),
    );
    const { imported, skipped } = await core.connections.importFile({ filePath });
    expect(skipped).toEqual([]);
    const copy = await core.connections.get({ id: imported[0] ?? '' });
    expect(copy.startupSql ?? null).toBeNull();
    expect(copy.preConnect ?? null).toBeNull();
  });

  test('parses no startup SQL or pre-connect command from any URL or file path', async ({ core }) => {
    for (const url of [
      'postgres://me@db.example.com/shop',
      'postgresql://me@db.example.com/shop',
      'mysql://me@db.example.com/shop',
      'mariadb://me@db.example.com/shop',
      '/tmp/contract/db.sqlite',
    ]) {
      const { draft: parsed } = await core.connections.parseUrl({ url });
      expect(parsed.startupSql ?? null).toBeNull();
      expect(parsed.preConnect ?? null).toBeNull();
    }
  });

  test('duplicates startup SQL and the pre-connect command with the connection', async ({ core }) => {
    const saved = await core.connections.save({
      draft: draft({ startupSql: STARTUP_SQL, preConnect: PRE_CONNECT }),
    });
    const copy = await core.connections.duplicate({ id: saved.id });
    expect(copy).toMatchObject({ startupSql: STARTUP_SQL, preConnect: PRE_CONNECT });
  });
  // WP 4.1 for WP 5.19: cloud tunnels and sign-in. The core keeps them (its store is JSON) and refuses to use them.
  test('tunnel and auth round-trip', async ({ core }) => {
    const tunnel = {
      kind: 'awsSsm' as const,
      target: 'i-0123456789abcdef0',
      remoteHost: 'db.internal',
      remotePort: 5432,
      accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
      profile: null,
      region: 'eu-west-1',
    };
    const auth = { kind: 'awsRdsIam' as const, accessKeyId: null, profile: null, region: 'eu-west-1' };
    // Sign-in needs TLS (2.45.0, authNeedsTls).
    const ssl = { mode: 'verify-full' as const, caFile: null, certFile: null, keyFile: null };
    const saved = await core.connections.save({ draft: draft({ tunnel, auth, ssl }) });
    expect(saved).toMatchObject({ tunnel, auth });
    expect(await core.connections.get({ id: saved.id })).toMatchObject({ tunnel, auth });
    await expect(
      core.connections.save({
        draft: draft({
          tunnel,
          ssh: { hops: [{ alias: 'b', host: null, port: null, user: null, auth: 'agent', keyFile: null }] },
        }),
      }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'tunnelConflict', field: 'tunnel' } });
  });

  // Review of #141: a conflict is the same INVALID_INPUT on both targets, from save and from test, before the core's
  // refusal of cloud connections.
  test('refuses a tunnel with SSH, and cloud sign-in with a password-printing command, with a stable reason', async ({
    core,
  }) => {
    const hops = [{ alias: 'b', host: null, port: null, user: null, auth: 'agent' as const, keyFile: null }];
    const tunnel = {
      kind: 'kubernetes' as const,
      kubeconfig: null,
      context: null,
      namespace: 'data',
      resource: { kind: 'service' as const, name: 'postgres' },
      remotePort: 5432,
    };
    const auth = { kind: 'gcpCloudSqlIam' as const, instance: 'p:r:db', ipType: 'private' as const };
    const conflicts = [
      [draft({ tunnel, ssh: { hops } }), 'tunnelConflict', 'tunnel'],
      [draft({ auth, preConnect: { ...PRE_CONNECT, output: 'password' } }), 'authConflict', 'auth'],
    ] as const;
    for (const [conflicting, reason, field] of conflicts) {
      for (const call of [core.connections.save, core.connections.test])
        await expect(call({ draft: conflicting })).rejects.toMatchObject({
          code: 'INVALID_INPUT',
          data: { reason, field },
        });
    }
  });

  // 2.55.0: a connection can name a saved Server to tunnel through; the id is all it keeps of the Server.
  test('saves a connection through a saved Server, and refuses an unknown one or one with its own hops too', async ({
    core,
  }) => {
    const server = await core.servers.create({
      draft: {
        name: 'contract-bastion',
        host: 'bastion.example.com',
        port: 22,
        user: 'ops',
        auth: 'password',
        keyPath: null,
        jumpHosts: [],
        environment: 'production',
        color: null,
        secretPolicy: 'store',
      },
    });
    const saved = await core.connections.save({ draft: draft({ sshServerId: server.id }) });
    expect(saved).toMatchObject({ sshServerId: server.id, ssh: null, storedSecrets: [] });
    expect(await core.connections.get({ id: saved.id })).toEqual(saved);
    expect((await core.connections.duplicate({ id: saved.id })).sshServerId).toBe(server.id);
    await expect(
      core.connections.save({ draft: draft({ sshServerId: 'no-such-server' }) }),
    ).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    const hops = [{ alias: 'b', host: null, port: null, user: null, auth: 'agent' as const, keyFile: null }];
    for (const call of [core.connections.save, core.connections.test])
      await expect(call({ draft: draft({ sshServerId: server.id, ssh: { hops } }) })).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        data: { field: 'sshServerId' },
      });
  });

  // 2.56.0: a Server a connection tunnels through can't be removed, so the connection never names one that's gone.
  test('refuses to remove a Server a connection tunnels through, naming the connection', async ({ core }) => {
    const server = await core.servers.create({
      draft: {
        name: 'contract-in-use',
        host: 'bastion.example.com',
        port: 22,
        user: 'ops',
        auth: 'agent',
        keyPath: null,
        jumpHosts: [],
        environment: 'production',
        color: null,
        secretPolicy: 'store',
      },
    });
    const saved = await core.connections.save({
      draft: draft({ name: 'through-server', sshServerId: server.id }),
    });
    await expect(core.servers.remove({ id: server.id })).rejects.toMatchObject({
      code: 'SERVER_IN_USE',
      data: { uses: [{ kind: 'connection', connectionId: saved.id, connectionName: 'through-server' }] },
    });
    await core.connections.delete({ id: saved.id });
    await core.servers.remove({ id: server.id });
    await expect(core.servers.get({ id: server.id })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  // WP 5.20 (2.47.0): every writer says so to every window, so sync's imports reach open lists too.
  test('connections.save broadcasts connections.changed', async ({ core, openWindow }) => {
    const other = openWindow('w2');
    let heard = 0;
    other.on('connections.changed', () => heard++);
    const saved = await core.connections.save({ draft: draft() });
    await expect.poll(() => heard).toBe(1);
    await core.connections.delete({ id: saved.id });
    await expect.poll(() => heard).toBe(2);
  });
});
