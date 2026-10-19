import { mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';

import type { ConnectionConfig, PromptRequest } from '@suite/contracts';
import type { ConnectParams } from '@suite/driver-api';
import { mysqlDescriptor } from '@suite/driver-mysql';
import { postgresDescriptor } from '@suite/driver-postgres';
import { installRecorder, listLoopbackConnections, type Recorder } from '@suite/egress/testing';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { savedGrantsOf } from '#core/files';
import { createMemoryStore, silentLogger } from '#core/index';
import { createRuntime } from '#core/runtime';
import { runtimeInternals } from '#core/runtime/internals';
import { createDriverRegistry } from '#core/server/drivers';
import { connectionConfig, fakeMain, recordingEvents, windowA } from '../runtime/fakes';
import { credential } from './live';

// Review Focus 3 of F2 (suite principles §3.2) against the shared Docker environment (`pnpm test:env:up`): the real
// drivers and @suite/ssh open their sockets through the core's gate. Listed-loopback mode lists the test servers
// (all on 127.0.0.1), and the recorder sees every destination the process reaches, so the two can be compared.

const ENV_HOME = process.env['SUITE_TEST_ENV_HOME'] ?? path.join(homedir(), '.suite-test-env');
const CA = path.join(ENV_HOME, 'tls', 'ca.crt');
const KEY = path.join(ENV_HOME, 'ssh', 'id_ed25519');

beforeAll(() => listLoopbackConnections());
afterAll(() => listLoopbackConnections(false));

let recorder: Recorder;
let root: string;
const cleanups: (() => Promise<void>)[] = [];
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'suite-egress-integration-'));
  recorder = installRecorder({ loopback: true });
});
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup().catch(() => undefined);
  recorder.uninstall();
  rmSync(root, { recursive: true, force: true });
});

/**
 * A runtime with connection `c` saved; host keys are accepted once. `chooseKeys` is the user choosing keys in the
 * connection form (ROB-121).
 */
function setup(config: Partial<Omit<ConnectionConfig, 'storedSecrets'>>, password: string) {
  const store = createMemoryStore();
  store.connections.save(connectionConfig({ id: 'c', ...config }));
  store.secrets.set('c', 'dbPassword', { ciphertext: `enc:${password}`, backend: 'test' });
  const events = recordingEvents();
  const paths = { dataDir: root, tempDir: root, logsDir: root };
  const runtime = createRuntime({
    store,
    main: fakeMain().main,
    drivers: createDriverRegistry([postgresDescriptor, mysqlDescriptor]),
    events,
    logger: silentLogger,
    paths,
  });
  const internals = runtimeInternals(runtime);
  events.toOrigin = (origin, event, payload) => {
    const request = payload as PromptRequest;
    if (event === 'prompt.request' && request.kind === 'hostKey')
      queueMicrotask(() =>
        internals.prompts.respond(origin, request.promptId, { kind: 'hostKey', decision: 'acceptOnce' }),
      );
  };
  cleanups.push(() => runtime.connections.close('c', windowA));
  const chooseKeys = (files: string[]) =>
    savedGrantsOf({ store, paths, logger: silentLogger }).grant('key', files);
  return { internals, gate: internals.egress, chooseKeys };
}

const pgPassword = () => credential('SUITE_PG_PASSWORD');
const mysqlPassword = () => credential('SUITE_MYSQL_PASSWORD');
const tls = (mode: 'require' | 'verify-full') => ({
  mode,
  caFile: mode === 'verify-full' ? CA : null,
  certFile: null,
  keyFile: null,
});
const destinations = () =>
  recorder
    .destinations()
    .map((d) => `${d.host}:${d.port}`)
    .sort();
const listed = (gate: ReturnType<typeof setup>['gate']) =>
  gate
    .ledger()
    .map((row) => `${row.host}:${row.port}`)
    .sort();

describe('the drivers connect through the gate', () => {
  it('pg18 over verify-full TLS: the ledger lists exactly what the process reached', async () => {
    const { internals, gate, chooseKeys } = setup(
      {
        engine: 'postgres',
        host: '127.0.0.1',
        port: 54318,
        user: 'postgres',
        database: 'postgres',
        ssl: tls('verify-full'),
      },
      pgPassword(),
    );
    await chooseKeys([CA]);
    await internals.connections.open('c', windowA);
    expect(destinations()).toEqual(['127.0.0.1:54318']);
    expect(listed(gate)).toEqual(destinations());
    expect(gate.ledger()[0]).toMatchObject({
      protocol: 'tcp',
      reason: 'database',
      source: { kind: 'connection', id: 'c' },
    });
  });

  it('mysql84 over TLS: the ledger lists exactly what the process reached', async () => {
    const { internals, gate } = setup(
      { engine: 'mysql', host: '127.0.0.1', port: 33084, user: 'root', database: null, ssl: tls('require') },
      mysqlPassword(),
    );
    await internals.connections.open('c', windowA);
    expect(destinations()).toEqual(['127.0.0.1:33084']);
    expect(listed(gate)).toEqual(destinations());
  });

  it.each([
    ['pg', postgresDescriptor, 5432],
    ['mysql', mysqlDescriptor, 3306],
  ] as const)(
    '%s fails with EGRESS_DENIED for a host no rule allows, and reaches nothing',
    async (_name, descriptor, port) => {
      const { gate } = setup({}, 'unused');
      const params: ConnectParams = {
        host: 'db.unlisted.example',
        port,
        socketPath: null,
        user: 'nobody',
        password: null,
        database: null,
        file: null,
        ssl: { mode: 'disable', ca: null, cert: null, key: null, servername: null },
        options: {},
        readOnly: false,
        applicationName: 'egress integration',
        connectTimeoutMs: 5000,
        statementTimeoutMs: null,
        socketFactory: () =>
          gate.socket({ applet: 'database', reason: 'database', source: { kind: 'connection', id: 'c' } }),
      };
      await expect(descriptor.connect(params, new AbortController().signal)).rejects.toMatchObject({
        code: 'EGRESS_DENIED',
        data: { host: 'db.unlisted.example', port },
      });
      expect(recorder.destinations()).toEqual([]);
    },
  );
});

describe('bastion-a → bastion-b → pg-private', () => {
  const hop = (host: string, port: number) => ({
    alias: null,
    host,
    port,
    user: 'suite',
    auth: 'key' as const,
    keyFile: KEY,
  });

  it('makes exactly one socket out, to 127.0.0.1:22022, and lists only that and the tunnel’s local end', async () => {
    const { internals, gate, chooseKeys } = setup(
      {
        engine: 'postgres',
        host: 'pg-private',
        port: 5432,
        user: 'postgres',
        database: 'postgres',
        ssl: { mode: 'disable', caFile: null, certFile: null, keyFile: null },
        ssh: { hops: [hop('127.0.0.1', 22022), hop('bastion-b', 22)] },
      },
      pgPassword(),
    );
    await chooseKeys([KEY]);
    await internals.connections.open('c', windowA);
    const tunnel = internals.connections.ready('c').tunnel;
    if (!tunnel) throw new Error('no tunnel');
    expect(destinations()).toEqual(['127.0.0.1:22022', `127.0.0.1:${tunnel.localPort}`].sort());
    expect(listed(gate)).toEqual(destinations());
    const ssh = gate.ledger().find((row) => row.port === 22022);
    expect(ssh).toMatchObject({ protocol: 'ssh', reason: 'ssh', count: 1 });
  });
});
