import { homedir } from 'node:os';
import path from 'node:path';

import { isSuiteError, type ConnectionConfig, type PromptRequest } from '@suite/contracts';
import type { DriverDescriptor } from '@suite/driver-api';
import { postgresDescriptor } from '@suite/driver-postgres';
import { createEgressGate, memoryLedgerSink } from '@suite/egress';
import * as ssh from '@suite/ssh';
import { afterEach, describe, expect, it } from 'vitest';

import { createConnectionManager, type RuntimeConnectionManager } from '#core/runtime/connection-manager';
import { createPromptManager } from '#core/runtime/prompts';
import { createSafetyGate } from '#core/runtime/safety';
import { createSecretBroker } from '#core/runtime/secrets';
import { defaultSshApi } from '#core/runtime/ssh-api';
import { createDriverRegistry } from '#core/server/drivers';
import { createMemoryStore } from '#core/store/memory';
import {
  connectionConfig,
  fakeMain,
  recordingEvents,
  recordingLogger,
  savedGrants,
  windowA,
} from '../runtime/fakes';

// The connection runtime against the shared Docker environment (test/env, spec 04 §2): Postgres directly and
// through the two-bastion topology, and reconnect after the server kills a backend (acceptance criteria 6 and 8).
// Each block skips while its driver or @suite/ssh is still a WP 0.2 stub; they switch on at C1.

const PG_PASSWORD = 'suite';
const ENV_HOME = process.env['SUITE_TEST_ENV_HOME'] ?? path.join(homedir(), '.suite-test-env');

/** Whether a driver is implemented: its stub rejects every connect with UNSUPPORTED. */
async function driverAvailable(descriptor: DriverDescriptor): Promise<boolean> {
  try {
    const session = await descriptor.connect(
      {
        host: '127.0.0.1',
        port: 1,
        socketPath: null,
        user: 'nobody',
        password: null,
        database: null,
        file: null,
        ssl: { mode: 'disable', ca: null, cert: null, key: null, servername: null },
        options: {},
        readOnly: false,
        applicationName: 'probe',
        connectTimeoutMs: 1000,
        statementTimeoutMs: null,
      },
      AbortSignal.timeout(2000),
    );
    await session.close();
    return true;
  } catch (error) {
    return !(isSuiteError(error) && error.code === 'UNSUPPORTED');
  }
}

async function sshAvailable(): Promise<boolean> {
  try {
    await ssh.resolveHops([]);
    return true;
  } catch (error) {
    return !(isSuiteError(error) && error.code === 'UNSUPPORTED');
  }
}

const postgres = await driverAvailable(postgresDescriptor);
const tunnels = postgres && (await sshAvailable());

const managers: RuntimeConnectionManager[] = [];
afterEach(async () => {
  for (const manager of managers.splice(0)) await manager.close('pg', windowA).catch(() => undefined);
});

/** A manager over the real Postgres driver and @suite/ssh; host-key prompts are accepted once. */
function setup(config: Partial<Omit<ConnectionConfig, 'storedSecrets'>>) {
  const store = createMemoryStore();
  store.connections.save(connectionConfig({ id: 'pg', engine: 'postgres', user: 'postgres', ...config }));
  store.secrets.set('pg', 'dbPassword', { ciphertext: `enc:${PG_PASSWORD}`, backend: 'test' });
  const events = recordingEvents();
  const logger = recordingLogger();
  const prompts = createPromptManager({ events });
  events.toOrigin = (origin, event, payload) => {
    if (event === 'prompt.request' && (payload as PromptRequest).kind === 'hostKey')
      queueMicrotask(() =>
        prompts.respond(origin, (payload as PromptRequest).promptId, {
          kind: 'hostKey',
          decision: 'acceptOnce',
        }),
      );
  };
  const drivers = createDriverRegistry([postgresDescriptor]);
  const { main } = fakeMain();
  const secrets = createSecretBroker({ store, main, prompts, logger, drivers });
  const grants = savedGrants(store);
  const manager = createConnectionManager({
    store,
    secrets,
    drivers,
    events,
    logger,
    prompts,
    ssh: defaultSshApi,
    egress: createEgressGate({ sink: memoryLedgerSink() }),
    applicationName: 'suite-integration',
    main,
    safety: createSafetyGate({ store }),
    savedGrants: grants,
  });
  managers.push(manager);
  return { manager, events, grants };
}

const run = {
  origin: 'editor' as const,
  batchSize: 100,
  onColumns: () => undefined,
  onRows: () => Promise.resolve(),
};
const opts = () => ({ ...run, signal: new AbortController().signal });

describe.skipIf(!postgres)('runtime against Postgres 14 (direct)', () => {
  const direct = { host: '127.0.0.1', port: 54314, database: 'postgres' };

  it('opens and reports the server', async () => {
    const { manager } = setup(direct);
    const info = await manager.open('pg', windowA);
    expect(info.serverVersion).toMatch(/PostgreSQL 14/);
    expect(info.currentDatabase).toBe('postgres');
  });

  it('reconnects an idle session after the server killed its backend (criterion 6)', async () => {
    const { manager } = setup(direct);
    await manager.open('pg', windowA);
    const tab = await manager.session('pg', 'tab:t1');
    const other = await manager.session('pg', 'tab:killer');
    await other.execute(`SELECT pg_terminate_backend(${tab.driver.backendId ?? 0})`, opts());
    await expect(tab.execute('SELECT 1', opts())).resolves.toMatchObject({ returnedRows: true });
  });

  it('reports CONNECTION_LOST for a backend killed inside a transaction (criterion 6)', async () => {
    const { manager } = setup(direct);
    await manager.open('pg', windowA);
    const tab = await manager.session('pg', 'tab:t1');
    const other = await manager.session('pg', 'tab:killer');
    await tab.execute('BEGIN', opts());
    await other.execute(`SELECT pg_terminate_backend(${tab.driver.backendId ?? 0})`, opts());
    await expect(tab.execute('SELECT 1', opts())).rejects.toMatchObject({ code: 'CONNECTION_LOST' });
  });
});

describe.skipIf(!tunnels)('runtime through bastion-a → bastion-b → pg-private (criterion 8)', () => {
  const keyFile = path.join(ENV_HOME, 'ssh', 'id_ed25519');
  const hop = (host: string, port: number) => ({
    alias: null,
    host,
    port,
    user: 'suite',
    auth: 'key' as const,
    keyFile,
  });
  const config = {
    host: 'pg-private',
    port: 5432,
    database: 'postgres',
    ssh: { hops: [hop('127.0.0.1', 22022), hop('bastion-b', 22)] },
  };

  it('opens through both hops, reporting each', async () => {
    const { manager, events, grants } = setup(config);
    // ROB-121: the user chose the key in the connection form.
    await grants.grant('key', [keyFile]);
    await expect(manager.open('pg', windowA)).resolves.toMatchObject({ engine: 'postgres' });
    const details = events.of('connection.state').map((e) => (e.payload as { state: string }).state);
    expect(details.filter((s) => s === 'sshConnecting')).toHaveLength(2);
  });

  it('tests the draft with a step per hop', async () => {
    const { manager, grants } = setup(config);
    await grants.grant('key', [keyFile]);
    const result = await manager.test(
      {
        ...connectionConfig({ engine: 'postgres', user: 'postgres', ...config }),
        secrets: { dbPassword: PG_PASSWORD },
      },
      windowA,
    );
    expect(result.ok).toBe(true);
    expect(result.steps.map((s) => s.step)).toEqual(['sshHop', 'sshHop', 'tcp', 'tls', 'auth', 'ready']);
  });
});
