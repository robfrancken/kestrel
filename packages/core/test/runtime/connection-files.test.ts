import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import * as fsPromises from 'node:fs/promises';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { withBrand } from '@suite/brand';
import type { ConnectionConfig, DriverInfo, SshAuthMethod, SshHop } from '@suite/contracts';
import { createFakeDriver, type ConnectParams, type DriverDescriptor } from '@suite/driver-api';
import { createEgressGate, memoryLedgerSink } from '@suite/egress';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createSavedPathGrants, type SavedPathGrants } from '#core/files/saved-grants';
import {
  engineUsesFile,
  requireConnectionFiles,
  requireHopKeys,
  requireLocalSocket,
  usesFile,
} from '#core/runtime/connection-files';
import { createConnectionManager } from '#core/runtime/connection-manager';
import { createPromptManager } from '#core/runtime/prompts';
import { createSafetyGate } from '#core/runtime/safety';
import { createSecretBroker } from '#core/runtime/secrets';
import { createDriverRegistry } from '#core/server/drivers';
import { createMemoryStore } from '#core/store/memory';
import type { AppStore } from '#core/store/types';
import { clearTouched, offLimits, symlinkOrSkip, touchedPaths, useLinksOut } from '../files/fs-guard';
import { connectionConfig, fakeMain, fakeSsh, recordingEvents, recordingLogger, windowA } from './fakes';

vi.mock('node:fs/promises', async (original) =>
  (await import('../files/fs-guard')).guardedFs(await original()),
);

// ROB-121: a connection opens, tests, tunnels and backs up with only the files the user chose for it in one of main's
// dialogs: its SQLite file as a database, its TLS files and SSH hop keys as keys. Only what it will use is checked, and
// the driver, @suite/ssh and the dump tools get the checked real paths. A socket needs no grant, but it must be local.

const notChosen = { code: 'INVALID_INPUT', data: { reason: 'notChosen' } };
const DATABASE_HINT = 'Edit the connection and choose the file with Browse…';
const KEY_HINT = 'Edit the connection or server and choose the key with Browse…';
const notLocal = { code: 'INVALID_INPUT', message: 'The socket path must be a local socket or pipe' };
const unchosen = (name: string, hint: string) => ({
  ...notChosen,
  message: withBrand(`${name} wasn't chosen in {brand}`),
  hint,
});
const posixOnly = it.skipIf(process.platform === 'win32');

/**
 * A fake driver registered as `engine`, claiming its engine id as its URL scheme (the registry refuses two drivers on
 * one scheme); as SQLite's, its form has a `file` field (a driver that opens a file).
 */
function fakeDriver(engine: string): DriverDescriptor {
  const { descriptor } = createFakeDriver({ engine, databases: ['postgres'] });
  const info = { ...descriptor.info, urlSchemes: [engine] };
  if (engine !== 'sqlite') return { ...descriptor, info };
  const file = { key: 'file', label: 'Database file', kind: 'file', required: true, group: 'main' } as const;
  return { ...descriptor, info: { ...info, fields: [file, ...info.fields] } };
}
const SQLITE: DriverInfo = fakeDriver('sqlite').info;
const POSTGRES: DriverInfo = fakeDriver('postgres').info;
/** A SQLite connection on `file`. */
const sqlite = (file: string | null, extra: Partial<Omit<ConnectionConfig, 'storedSecrets'>> = {}) =>
  connectionConfig({ engine: 'sqlite', host: null, port: null, database: null, file, ...extra });

const hop = (auth: SshAuthMethod, keyFile: string | null): SshHop => ({
  alias: null,
  host: 'bastion.example.com',
  port: null,
  user: null,
  auth,
  keyFile,
});
const tls = (keyFile: string | null, mode: ConnectionConfig['ssl']['mode'] = 'require') => ({
  mode,
  caFile: null,
  certFile: null,
  keyFile,
});

let root: string;
let store: AppStore;
let grants: SavedPathGrants;
beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), 'connection-files-')));
  for (const dir of ['data', 'work']) mkdirSync(path.join(root, dir));
  store = createMemoryStore();
  grants = createSavedPathGrants({
    store,
    paths: {
      dataDir: path.join(root, 'data'),
      tempDir: path.join(root, 'temp'),
      logsDir: path.join(root, 'logs'),
    },
    home: path.join(root, 'work'),
  });
  clearTouched();
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** A path in the work folder, which is also the home folder `~` names. */
const work = (...names: string[]) => path.join(root, 'work', ...names);
/** A new empty file in the work folder. */
const file = (name: string): string => {
  writeFileSync(work(name), '');
  return work(name);
};

/**
 * A connection manager over `configs` (each with its password stored, and the bastion's host key known), recording
 * what the driver connects with, the files it reads and what @suite/ssh is given.
 */
function managerOf(...configs: Omit<ConnectionConfig, 'storedSecrets'>[]) {
  const connects: ConnectParams[] = [];
  const recording = (descriptor: DriverDescriptor): DriverDescriptor => ({
    ...descriptor,
    connect: (params, signal) => (connects.push(params), descriptor.connect(params, signal)),
  });
  for (const config of configs) {
    store.connections.save(config);
    store.secrets.set(config.id, 'dbPassword', { ciphertext: 'enc:pw', backend: 'keychain' });
  }
  store.knownHosts.add({
    host: 'bastion.example.com',
    port: 22,
    keyType: 'ssh-ed25519',
    fingerprintSha256: 'SHA256:KEY0',
  });
  const events = recordingEvents();
  const logger = recordingLogger();
  const prompts = createPromptManager({ events });
  const { main } = fakeMain();
  const drivers = createDriverRegistry(
    ['fake', 'postgres', 'sqlite'].map((engine) => recording(fakeDriver(engine))),
  );
  const ssh = fakeSsh();
  const reads: string[] = [];
  const egress = createEgressGate({ sink: memoryLedgerSink() });
  const manager = createConnectionManager({
    store,
    secrets: createSecretBroker({ store, main, prompts, logger, drivers }),
    drivers,
    events,
    logger,
    prompts,
    ssh,
    egress,
    applicationName: 'App',
    main,
    safety: createSafetyGate({ store }),
    readFile: (read) => (reads.push(read), Promise.resolve('PEM')),
    savedGrants: grants,
  });
  return { manager, connects, reads, ssh, egress };
}

// #115's review: one predicate decides whether a connection opens a database file, also where only its record is at
// hand (backup, restore and transfer.restore).
describe('usesFile: whether a connection opens a database file', () => {
  it("decides by the driver's form, also from an engine alone, and is false for an engine no driver provides", () => {
    const drivers = createDriverRegistry([
      fakeDriver('postgres'),
      fakeDriver('sqlite'),
      { ...fakeDriver('fake'), info: { ...SQLITE, engine: 'fake', urlSchemes: ['fake'] } },
    ]);
    expect(usesFile(SQLITE)).toBe(true);
    expect(usesFile(POSTGRES)).toBe(false);
    expect(engineUsesFile(drivers, 'sqlite')).toBe(true);
    expect(engineUsesFile(drivers, 'postgres')).toBe(false);
    // Any driver whose form has a file field opens one, whatever its name.
    expect(engineUsesFile(drivers, 'fake')).toBe(true);
    expect(engineUsesFile(drivers, 'mysql')).toBe(false);
  });
});

describe('connections use only the files the user chose for them', () => {
  it('a SQLite file never chosen is refused, naming the file', async () => {
    const db = file('app.sqlite');
    const { manager, connects } = managerOf(sqlite(db));
    await expect(manager.open('conn-1', windowA)).rejects.toMatchObject(
      unchosen('app.sqlite', DATABASE_HINT),
    );
    // A key grant for it doesn't open it as a database.
    await grants.grant('key', [db]);
    await expect(manager.open('conn-1', windowA)).rejects.toMatchObject(notChosen);
    await expect(manager.test(sqlite(db), windowA)).rejects.toMatchObject(notChosen);
    expect(connects).toEqual([]);
  });

  it('a database grant opens it, and the driver gets the real path', async (context) => {
    mkdirSync(work('real'));
    const db = path.join(work('real'), 'app.sqlite');
    writeFileSync(db, '');
    symlinkOrSkip(work('real'), work('linked'), (note) => context.skip(note));
    // Chosen through the link; saved with `~`, which the driver would expand itself.
    await grants.grant('database', [work('linked', 'app.sqlite')]);
    const config = sqlite('~/linked/app.sqlite');
    const { manager, connects } = managerOf(config);
    await manager.open('conn-1', windowA);
    expect((await manager.test(config, windowA)).ok).toBe(true);
    expect(connects.map((params) => params.file)).toEqual([db, db]);
  });

  it("':memory:' needs no grant", async () => {
    for (const name of [':memory:', '']) {
      expect((await requireConnectionFiles(sqlite(name), grants, SQLITE)).file).toBe(name);
    }
    expect(touchedPaths(fsPromises)).toEqual([]);
  });

  it('a leftover file on a Postgres record never blocks the open, and is dropped', async () => {
    // After an engine switch, say: Postgres opens no file, and the user couldn't choose one for it in the form.
    const { manager, connects, egress } = managerOf(
      connectionConfig({ engine: 'postgres', file: '/net/host/old.sqlite' }),
    );
    await manager.open('conn-1', windowA);
    expect(connects.map((params) => params.file)).toEqual([null]);
    // Nor does it keep the connection's own host from being allowed.
    expect(egress.isAllowed({ host: 'db.internal', port: 5432, protocol: 'tcp' })).toBe(true);
    expect(touchedPaths(fsPromises)).toEqual([]);
  });

  it('TLS files are checked only when ssl.mode is not disable', async () => {
    const key = file('client.key');
    // Leftovers from before TLS was turned off never block, and nothing reads them.
    const leftovers = {
      mode: 'disable',
      caFile: '/net/host/ca.pem',
      certFile: 'relative.pem',
      keyFile: key,
    } as const;
    expect(
      (await requireConnectionFiles(connectionConfig({ ssl: leftovers }), grants, POSTGRES)).ssl,
    ).toEqual(tls(null, 'disable'));
    expect(touchedPaths(fsPromises)).toEqual([]);

    const { manager, reads } = managerOf(connectionConfig({ ssl: tls('~/client.key') }));
    await expect(manager.open('conn-1', windowA)).rejects.toMatchObject(unchosen('client.key', KEY_HINT));
    await grants.grant('key', [key]);
    await manager.open('conn-1', windowA);
    expect(reads).toEqual([key]);
    // The dump tools get the checked path too.
    const endpoint = await manager.toolEndpoint('conn-1', null, windowA);
    expect(endpoint.ssl).toEqual(tls(key));
  });

  it('hop keys are checked only when SSH is on', async () => {
    const key = file('id_work');
    expect(await requireConnectionFiles(connectionConfig({ ssh: null }), grants, POSTGRES)).toMatchObject({
      ssh: null,
    });
    // A hop whose sign-in reads no key file never blocks on a leftover one, and @suite/ssh doesn't get it.
    expect(
      await requireHopKeys([hop('password', '/net/host/id_old'), hop('agent', 'id_old')], grants),
    ).toEqual([hop('password', null), hop('agent', null)]);
    expect(touchedPaths(fsPromises)).toEqual([]);

    const { manager, ssh } = managerOf(connectionConfig({ ssh: { hops: [hop('key', '~/id_work')] } }));
    await expect(manager.open('conn-1', windowA)).rejects.toMatchObject(unchosen('id_work', KEY_HINT));
    expect(ssh.tunnels).toEqual([]);
    await grants.grant('key', [key]);
    await manager.open('conn-1', windowA);
    expect(ssh.tunnels.map((tunnel) => tunnel.options.hops[0]?.keyFiles)).toEqual([[key]]);
  });

  it("checks a Kubernetes tunnel's kubeconfig as a key and hands on its real path (WP 5.19)", async () => {
    const kubeconfig = file('kubeconfig');
    const tunnel = {
      kind: 'kubernetes' as const,
      kubeconfig,
      context: 'staging',
      namespace: 'data',
      resource: { kind: 'service' as const, name: 'postgres' },
      remotePort: 5432,
    };
    await expect(
      requireConnectionFiles(connectionConfig({ tunnel }), grants, POSTGRES),
    ).rejects.toMatchObject(notChosen);
    await grants.grant('key', [kubeconfig]);
    expect((await requireConnectionFiles(connectionConfig({ tunnel }), grants, POSTGRES)).tunnel).toEqual({
      ...tunnel,
      kubeconfig: realpathSync(kubeconfig),
    });
    const fallback = { ...tunnel, kubeconfig: null };
    expect(
      (await requireConnectionFiles(connectionConfig({ tunnel: fallback }), grants, POSTGRES)).tunnel,
    ).toEqual(fallback);
  });

  it("refuses a key path it can't make absolute before touching anything", async () => {
    await grants.grant('key', [file('id_work')]);
    clearTouched();
    for (const keyFile of ['%d/id_work', 'id_work', '.ssh/id_work', '~other/id_work']) {
      await expect(requireHopKeys([hop('key', keyFile)], grants)).rejects.toMatchObject({
        ...notChosen,
        hint: KEY_HINT,
      });
      await expect(
        requireConnectionFiles(connectionConfig({ ssl: tls(keyFile, 'verify-full') }), grants, POSTGRES),
      ).rejects.toMatchObject(notChosen);
    }
    expect(touchedPaths(fsPromises)).toEqual([]);
  });

  it('a picked ca%20bundle.pem with a key grant opens', async () => {
    // Only @suite/ssh expands % tokens: the driver and the dump tools get the name as it is.
    const ca = file('ca%20bundle.pem');
    const { manager, reads } = managerOf(
      connectionConfig({ ssl: { ...tls(null, 'verify-full'), caFile: ca } }),
    );
    await grants.grant('key', [ca]);
    await manager.open('conn-1', windowA);
    expect(reads).toEqual([ca]);
    expect((await manager.toolEndpoint('conn-1', null, windowA)).ssl.caFile).toBe(ca);
  });

  it('a hop key whose real path contains % reaches ssh escaped', async (context) => {
    // ssh reads %% as %: it opens exactly the checked file, never one a token names.
    const key = file('id_50%h');
    const { manager, ssh } = managerOf(connectionConfig({ ssh: { hops: [hop('key', key)] } }));
    await grants.grant('key', [key]);
    await manager.open('conn-1', windowA);
    expect(ssh.tunnels.map((tunnel) => tunnel.options.hops[0]?.keyFiles)).toEqual([[work('id_50%%h')]]);
    // Also when a link it was chosen through leads there.
    symlinkOrSkip(key, work('id_link'), (note) => context.skip(note));
    await grants.grant('key', [work('id_link')]);
    expect(await requireHopKeys([hop('auto', work('id_link'))], grants)).toEqual([
      hop('auto', work('id_50%%h')),
    ]);
  });

  it('one key pick serves two imported connections', async () => {
    // Imports keep their paths as text and grant nothing: each connection holding the key is refused until it is
    // chosen once.
    const key = file('id_work');
    const { manager, ssh } = managerOf(
      connectionConfig({ id: 'a', ssh: { hops: [hop('key', '~/id_work')] } }),
      connectionConfig({ id: 'b', ssh: { hops: [hop('auto', key)] } }),
    );
    for (const id of ['a', 'b'])
      await expect(manager.open(id, windowA)).rejects.toMatchObject(unchosen('id_work', KEY_HINT));
    await grants.grant('key', [key]);
    await manager.open('a', windowA);
    await manager.open('b', windowA);
    expect(ssh.tunnels.map((tunnel) => tunnel.options.hops[0]?.keyFiles)).toEqual([[key], [key]]);
  });
});

describe('sockets are local', () => {
  const linkOut = useLinksOut();

  it('a \\\\host\\pipe\\x socket is refused before connecting (INVALID_INPUT)', async () => {
    const connect = vi.spyOn(net, 'connect');
    try {
      for (const socket of [
        '\\\\host\\pipe\\x',
        '\\\\?\\UNC\\host\\pipe\\x',
        '\\\\?\\pipe\\x',
        '\\\\.\\pipe\\..\\UNC\\host\\pipe\\x',
        '\\\\.\\pipe\\a\\. \\b',
        '//./pipe/x',
        '\\\\.\\pipe\\',
        'C:\\run\\mysqld.sock',
      ])
        await expect(requireLocalSocket(socket, 'win32'), socket).rejects.toMatchObject(notLocal);
      // An open never reaches the driver (on this platform it isn't a local socket either).
      const { manager, connects } = managerOf(connectionConfig({ socketPath: '\\\\host\\pipe\\x' }));
      await expect(manager.open('conn-1', windowA)).rejects.toMatchObject(notLocal);
      expect(connects).toEqual([]);
      expect(connect).not.toHaveBeenCalled();
      expect(touchedPaths(fsPromises)).toEqual([]);
    } finally {
      connect.mockRestore();
    }
  });

  it('\\\\.\\pipe\\MySQL is allowed', async () => {
    for (const socket of ['\\\\.\\pipe\\MySQL', '\\\\.\\PIPE\\LOCAL\\mysql'])
      await expect(requireLocalSocket(socket, 'win32')).resolves.toBeUndefined();
  });

  posixOnly(
    'a POSIX socket is an absolute path outside /net and /proc, also through its links',
    async (context) => {
      for (const socket of [
        '/net/host/mysql.sock',
        '/proc/self/root/tmp/mysql.sock',
        'mysql.sock',
        '~/mysql.sock',
      ])
        await expect(requireLocalSocket(socket), socket).rejects.toMatchObject(notLocal);
      expect(touchedPaths(fsPromises)).toEqual([]);
      linkOut('/net/host', work('remote'), (note) => context.skip(note));
      await expect(requireLocalSocket(work('remote', 'mysql.sock'))).rejects.toMatchObject(notLocal);
      expect(offLimits()).toEqual([]);
      // One that isn't there yet (the server isn't up) is fine.
      await expect(requireLocalSocket(work('run', 'mysqld.sock'))).resolves.toBeUndefined();
    },
  );

  posixOnly(
    "checks Postgres's socket folder given as its host, and neither when SSH carries the connection",
    async () => {
      await expect(
        requireConnectionFiles(connectionConfig({ host: '/net/host/run' }), grants, POSTGRES),
      ).rejects.toMatchObject(notLocal);
      expect(
        await requireConnectionFiles(connectionConfig({ host: work() }), grants, POSTGRES),
      ).toMatchObject({
        host: work(),
      });
      // Through a tunnel the host is its far end, and no socket here is used.
      const tunnelled = connectionConfig({
        host: '/net/host/run',
        socketPath: '/net/host/mysql.sock',
        ssh: { hops: [hop('agent', null)] },
      });
      expect(await requireConnectionFiles(tunnelled, grants, POSTGRES)).toMatchObject({
        host: '/net/host/run',
        socketPath: '/net/host/mysql.sock',
      });
    },
  );
});

// Hunt 5, design call 9: a test never makes the file New… named (the driver would, with `options.create`), so Cancel
// leaves nothing behind; Save makes it, through createFile.
describe('a new database file (New…)', () => {
  /** A SQLite connection on `target` that asks its driver to create the file, as New… does. */
  const fresh = (target: string, create = 'true') => sqlite(target, { options: { create } });

  it('a test opens nothing for a file not there yet, and answers ok with no steps', async () => {
    const { manager, connects } = managerOf();
    const target = work('new.sqlite');
    await grants.grant('database', [target]);
    expect(await manager.test(fresh(target), windowA)).toEqual({ ok: true, steps: [], serverVersion: null });
    expect(connects).toEqual([]);
  });

  it('a test opens a file that is there, and a missing one whose draft asks for no new file', async () => {
    const { manager, connects } = managerOf();
    const there = file('there.sqlite');
    const missing = work('missing.sqlite');
    await grants.grant('database', [there, missing]);
    expect((await manager.test(fresh(there), windowA)).ok).toBe(true);
    await manager.test(fresh(missing, 'false'), windowA);
    expect(connects.map((params) => params.file)).toEqual([there, missing]);
  });

  it("Save's createFile opens a new file once, with create on; a file there, or never chosen, it leaves", async () => {
    const { manager, connects } = managerOf();
    const target = work('new.sqlite');
    const there = file('there.sqlite');
    await grants.grant('database', [target, there]);
    await manager.createFile(fresh(target), windowA);
    expect(connects).toMatchObject([{ file: target, options: { create: 'true' } }]);
    await manager.createFile(fresh(there), windowA);
    await manager.createFile(fresh(work('unchosen.sqlite')), windowA);
    await manager.createFile(fresh(target, 'false'), windowA);
    expect(connects).toHaveLength(1);
  });
});
