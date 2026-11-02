import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { mysqlDescriptor } from '@suite/driver-mysql';
import { postgresDescriptor } from '@suite/driver-postgres';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createMemoryStore, silentLogger } from '#core/index';
import { createRuntime } from '#core/runtime';
import { runtimeInternals } from '#core/runtime/internals';
import { createDriverRegistry } from '#core/server/drivers';
import { fakeMain, recordingEvents, windowA } from '../runtime/fakes';
import { server, serverConnection, superuserPassword, type Server } from './live';

// WP 5.19 §3.11 (PR 6): a whole connection through the SSM fake to the shared Docker servers (`pnpm test:env:up`), with
// the RDS fake's fixed token (`FAKE_CLOUD_TOKEN`) as the password of a user made for the test. It opens, queries,
// loses its tunnel's child, and queries again through a new one behind the same local port.

const posix = process.platform !== 'win32';
const BIN = path.join(import.meta.dirname, '..', 'tunnels', 'fixtures', 'bin');
const suffix = Math.random().toString(36).slice(2, 8);
const USER = `suite_cloud_${suffix}`;
const TOKEN = `db.example.com:5432/?Action=connect&DBUser=${USER}&X-Amz-Date=20991231T000000Z&X-Amz-Expires=900&X-Amz-Signature=c0ffee${suffix}`;

const run = () => ({
  origin: 'editor' as const,
  signal: new AbortController().signal,
  batchSize: 100,
  onColumns: () => undefined,
  onRows: () => Promise.resolve(),
});

let root = '';
const cleanups: (() => Promise<void>)[] = [];
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'suite-cloud-integration-'));
  vi.stubEnv('FAKE_CLOUD_TOKEN', TOKEN);
});
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup().catch(() => undefined);
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

/** A runtime with `admin` (the superuser) and `cloud` (SSM tunnel + RDS IAM sign-in as the test's user) saved. */
async function setup(target: Server) {
  vi.stubEnv('FAKE_CLOUD_UPSTREAM', String(target.port));
  const store = createMemoryStore();
  store.connections.save(serverConnection(target, { id: 'admin', name: 'admin' }));
  store.secrets.set('admin', 'dbPassword', {
    ciphertext: `enc:${superuserPassword(target)}`,
    backend: 'test',
  });
  store.connections.save(
    serverConnection(target, {
      id: 'cloud',
      name: 'cloud',
      host: 'db.example.com',
      user: USER,
      ssl: { mode: 'require', caFile: null, certFile: null, keyFile: null },
      tunnel: {
        kind: 'awsSsm',
        target: 'i-0123456789abcdef0',
        remoteHost: 'db.example.com',
        remotePort: 5432,
        accessKeyId: null,
        profile: null,
        region: 'eu-west-1',
      },
      auth: { kind: 'awsRdsIam', accessKeyId: null, profile: null, region: 'eu-west-1' },
    }),
  );
  store.settings.set('connections.awsCliPath', path.join(BIN, 'aws'));
  store.settings.set('connections.ssmPluginPath', path.join(BIN, 'session-manager-plugin'));
  const runtime = createRuntime({
    store,
    main: fakeMain().main,
    drivers: createDriverRegistry([postgresDescriptor, mysqlDescriptor]),
    events: recordingEvents(),
    logger: silentLogger,
    paths: { dataDir: root, tempDir: path.join(root, 'tmp'), logsDir: path.join(root, 'logs') },
  });
  const internals = runtimeInternals(runtime);
  await runtime.connections.open('admin', windowA);
  const admin = await internals.connections.session('admin', 'tab:admin');
  const create =
    target.engine === 'postgres'
      ? `CREATE USER ${USER} WITH PASSWORD '${TOKEN}'`
      : `CREATE USER '${USER}'@'%' IDENTIFIED BY '${TOKEN}'`;
  await admin.execute(create, run());
  cleanups.push(async () => {
    await runtime.connections.close('cloud', windowA).catch(() => undefined);
    await admin.execute(`DROP USER ${target.engine === 'postgres' ? USER : `'${USER}'@'%'`}`, run());
    await runtime.connections.close('admin', windowA);
  });
  return { runtime, internals, store };
}

describe.skipIf(!posix).each(['pg18', 'mysql84'])(
  '%s through the SSM fake with RDS IAM sign-in',
  (service) => {
    it('connects, queries, and survives a tunnel restart', async () => {
      const { runtime, internals, store } = await setup(server(service));
      await runtime.connections.open('cloud', windowA);
      const first = await internals.connections.session('cloud', 'tab:1');
      await expect(first.execute('SELECT 1', run())).resolves.toBeDefined();
      const port = internals.connections.ready('cloud').tunnel?.localPort;
      // The tunnel's child dies; a new session's socket starts the next one behind the same local port.
      for (const row of store.trackedProcesses.list()) process.kill(row.pid, 'SIGKILL');
      const second = await internals.connections.session('cloud', 'tab:2');
      await expect(second.execute('SELECT 1', run())).resolves.toBeDefined();
      expect(internals.connections.ready('cloud').tunnel?.localPort).toBe(port);
    });
  },
);
