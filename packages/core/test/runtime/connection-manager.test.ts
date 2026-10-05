import type { ConnectionConfig, PromptRequest } from '@suite/contracts';
import { createFakeDriver, fakeSql, type DriverDescriptor, type DriverSession } from '@suite/driver-api';
import { describe, expect, it } from 'vitest';

import { createConnectionManager } from '../../src/runtime/connection-manager';
import { runtimeInternals } from '../../src/runtime/internals';
import { createPromptManager } from '../../src/runtime/prompts';
import { createSecretBroker } from '../../src/runtime/secrets';
import { createDriverRegistry } from '../../src/server/drivers';
import { createMemoryStore } from '../../src/store/memory';
import {
  connectionConfig,
  fakeMain,
  fakeSsh,
  recordingEvents,
  recordingLogger,
  windowA,
  windowB,
  type FakeSshOptions,
} from './fakes';

const PASSWORD = 'pw-0f9a8e7d-secret';
const noop = { onColumns: () => undefined, onRows: () => Promise.resolve(), batchSize: 10 };
const run = () => ({ ...noop, origin: 'editor' as const, signal: new AbortController().signal });

interface SetupOptions {
  config?: Partial<Omit<ConnectionConfig, 'storedSecrets'>>;
  ssh?: FakeSshOptions;
  maxSessions?: number;
  switchInSession?: boolean;
}

function setup(options: SetupOptions = {}) {
  const fake = createFakeDriver({ password: PASSWORD, databases: ['postgres', 'other'] });
  const switched: string[] = [];
  let descriptor: DriverDescriptor = fake.descriptor;
  if (options.switchInSession) {
    descriptor = {
      ...fake.descriptor,
      capabilitiesFor: (server) => ({
        ...fake.descriptor.capabilitiesFor(server),
        databaseSwitchInSession: true,
      }),
      async connect(params, signal) {
        const session: DriverSession = await fake.descriptor.connect(params, signal);
        session.useDatabase = (name: string) => {
          switched.push(name);
          return Promise.resolve();
        };
        return session;
      },
    };
  }
  const store = createMemoryStore();
  if (options.maxSessions) store.settings.set('connections.maxSessions', options.maxSessions);
  store.connections.save(connectionConfig(options.config));
  store.secrets.set('conn-1', 'dbPassword', { ciphertext: `enc:${PASSWORD}`, backend: 'keychain' });
  const events = recordingEvents();
  const logger = recordingLogger();
  const prompts = createPromptManager({ events });
  const { main } = fakeMain();
  const drivers = createDriverRegistry([descriptor]);
  const secrets = createSecretBroker({ store, main, prompts, logger, drivers });
  const ssh = fakeSsh(options.ssh);
  const connectParams: { host: string | null; port: number | null; database: string | null }[] = [];
  const touched: string[] = [];
  const touch = store.connections.touch.bind(store.connections);
  store.connections.touch = (id) => (touched.push(id), touch(id));
  const original = descriptor.connect.bind(descriptor);
  descriptor.connect = (params, signal) => {
    connectParams.push({ host: params.host, port: params.port, database: params.database });
    return original(params, signal);
  };
  const manager = createConnectionManager({
    store,
    secrets,
    drivers,
    events,
    logger,
    prompts,
    ssh,
    applicationName: 'App',
    readFile: () => Promise.reject(new Error('no files')),
  });
  const states = () => events.of('connection.state').map((e) => (e.payload as { state: string }).state);
  return { fake, store, events, logger, manager, ssh, switched, connectParams, touched, states, prompts };
}

describe('connection manager: open and close', () => {
  it('opens a connection with its server info, capabilities, safety level and current database', async () => {
    const { manager, touched, states } = setup({ config: { safeMode: 'confirmAll' } });
    const info = await manager.open('conn-1', windowA);
    expect(info).toMatchObject({
      connectionId: 'conn-1',
      engine: 'fake',
      serverVersion: 'Fake 1.0',
      currentDatabase: 'postgres',
      currentSchema: 'public',
      capabilities: expect.objectContaining({ schemas: true }) as object,
      safety: { level: 'confirmAll', source: 'connection' },
      secretStorageWeak: false,
    });
    expect(manager.info('conn-1')).toEqual(info);
    expect(touched).toEqual(['conn-1']);
    expect(states()).toEqual(['opening', 'connecting', 'ready']);
  });

  it('shares one runtime between windows; the last close ends it', async () => {
    const { manager, fake, states } = setup();
    await manager.open('conn-1', windowA);
    await manager.open('conn-1', windowB);
    expect(fake.server.openSessions()).toBe(1);
    await manager.close('conn-1', windowA);
    expect(manager.info('conn-1')).not.toBeNull();
    await manager.close('conn-1', windowB);
    expect(manager.info('conn-1')).toBeNull();
    expect(fake.server.openSessions()).toBe(0);
    expect(states().at(-1)).toBe('closed');
  });

  it('shares one attempt between concurrent opens', async () => {
    const { manager, connectParams } = setup();
    const [a, b] = await Promise.all([manager.open('conn-1', windowA), manager.open('conn-1', windowB)]);
    expect(a).toEqual(b);
    expect(connectParams).toHaveLength(1);
  });

  it('closes everything when the last window goes away', async () => {
    const { manager, fake } = setup();
    await manager.open('conn-1', windowA);
    await manager.session('conn-1', 'tab:t1');
    await runtimeInternals({ connections: manager }).releaseOrigin(windowA);
    expect(manager.info('conn-1')).toBeNull();
    expect(fake.server.openSessions()).toBe(0);
  });

  it('answers NOT_FOUND for an unknown connection and UNSUPPORTED for an engine without a driver', async () => {
    const { manager, store } = setup();
    await expect(manager.open('nope', windowA)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    store.connections.save(connectionConfig({ id: 'redis', engine: 'redis' }));
    await expect(manager.open('redis', windowA)).rejects.toMatchObject({ code: 'UNSUPPORTED' });
  });

  it('ends in error with the driver’s FtError when connecting fails', async () => {
    const { manager, store, states, events } = setup();
    store.secrets.set('conn-1', 'dbPassword', { ciphertext: 'enc:wrong', backend: 'keychain' });
    await expect(manager.open('conn-1', windowA)).rejects.toMatchObject({ code: 'AUTH_FAILED' });
    expect(states().at(-1)).toBe('error');
    expect(events.of('connection.state').at(-1)?.payload).toMatchObject({ error: { code: 'AUTH_FAILED' } });
    expect(runtimeInternals({ connections: manager }).connectionState('conn-1')).toMatchObject({
      state: 'error',
      error: { code: 'AUTH_FAILED' },
    });
  });

  it('keeps no plaintext password in runtime state or logs after open', async () => {
    const { manager, logger, store } = setup({ config: { ssh: { hops: [hop('jump')] } } });
    store.knownHosts.add({
      host: 'jump',
      port: 22,
      keyType: 'ssh-ed25519',
      fingerprintSha256: 'SHA256:KEY0',
    });
    await manager.open('conn-1', windowA);
    await manager.session('conn-1', 'tab:t1');
    expect(JSON.stringify(manager)).not.toContain(PASSWORD);
    expect(JSON.stringify(runtimeInternals({ connections: manager }).debugState())).not.toContain(PASSWORD);
    expect(logger.lines.join('\n')).not.toContain(PASSWORD);
  });
});

const hop = (host: string) => ({
  alias: null,
  host,
  port: 22,
  user: 'me',
  auth: 'agent' as const,
  keyFile: null,
});

describe('connection manager: sessions', () => {
  it('creates sessions lazily per (database, key) on engines bound to one database', async () => {
    const { manager, fake } = setup();
    await manager.open('conn-1', windowA);
    const tab = await manager.session('conn-1', 'tab:t1');
    expect(await manager.session('conn-1', 'tab:t1')).toBe(tab);
    const other = await manager.session('conn-1', 'tab:t1', { database: 'other' });
    expect(other).not.toBe(tab);
    expect(other.database).toBe('other');
    expect(fake.server.openSessions()).toBe(3);
  });

  it('switches the database inside the session when the engine can', async () => {
    const { manager, switched, fake } = setup({ switchInSession: true });
    await manager.open('conn-1', windowA);
    const tab = await manager.session('conn-1', 'tab:t1');
    const same = await manager.session('conn-1', 'tab:t1', { database: 'other' });
    expect(same).toBe(tab);
    expect(switched).toEqual(['other']);
    expect(same.database).toBe('other');
    expect(fake.server.openSessions()).toBe(2);
  });

  it('closes only the least recently used idle tab: session at the limit, and reopens it on use', async () => {
    const { manager, fake } = setup({ maxSessions: 3 });
    await manager.open('conn-1', windowA); // meta
    const t1 = await manager.session('conn-1', 'tab:t1');
    await manager.session('conn-1', 'browse');
    await t1.execute('BEGIN', run()); // t1 is inside a transaction: never closed
    const t2 = await manager.session('conn-1', 'tab:t2'); // 4th: nothing idle to close
    expect(fake.server.openSessions()).toBe(4);
    await manager.session('conn-1', 'tab:t3'); // closes t2, the only idle tab: session
    expect(t2.state().open).toBe(false);
    expect(t1.state().open).toBe(true);
    expect(fake.server.openSessions()).toBe(4);
    const again = await manager.session('conn-1', 'tab:t2');
    expect(again.state().open).toBe(true);
    await expect(again.execute('SELECT 1 AS a', run())).resolves.toBeTruthy();
  });

  it('closes a session with commit or rollback and broadcasts session.state', async () => {
    const { manager, events } = setup();
    await manager.open('conn-1', windowA);
    const tab = await manager.session('conn-1', 'tab:t1');
    await tab.execute('BEGIN', run());
    await manager.closeSession('conn-1', 'tab:t1', 'rollback');
    expect(tab.state().open).toBe(false);
    expect(events.of('session.state').at(-1)?.payload).toMatchObject({
      sessionKey: 'tab:t1',
      open: false,
      transaction: 'idle',
    });
  });

  it('reconnects an idle session after the server dropped it; a transaction reports CONNECTION_LOST', async () => {
    const { manager, fake } = setup();
    await manager.open('conn-1', windowA);
    const idle = await manager.session('conn-1', 'tab:t1');
    const busy = await manager.session('conn-1', 'tab:t2');
    await busy.execute('BEGIN', run());
    fake.server.dropAllSessions();
    await expect(idle.execute('SELECT 1 AS a', run())).resolves.toMatchObject({
      returnedRows: true,
    });
    await expect(busy.execute('SELECT 1', run())).rejects.toMatchObject({
      code: 'CONNECTION_LOST',
      message: expect.stringContaining('transaction rolled back') as string,
    });
  });

  it('answers NOT_FOUND for sessions of a connection that is not open', async () => {
    const { manager } = setup();
    await expect(manager.session('conn-1', 'tab:t1')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('connection manager: SSH', () => {
  it('resolves hops, opens the tunnel with keepalive and host-key checks, and connects to the local end', async () => {
    const { manager, ssh, connectParams, states, store } = setup({
      config: { ssh: { hops: [hop('jump'), hop('inner')] } },
    });
    store.settings.set('connections.sshKeepaliveSeconds', 20);
    store.knownHosts.add({
      host: 'jump',
      port: 22,
      keyType: 'ssh-ed25519',
      fingerprintSha256: 'SHA256:KEY0',
    });
    store.knownHosts.add({
      host: 'inner',
      port: 22,
      keyType: 'ssh-ed25519',
      fingerprintSha256: 'SHA256:KEY1',
    });
    await manager.open('conn-1', windowA);
    const [tunnel] = ssh.tunnels;
    expect(tunnel?.options).toMatchObject({
      hops: [{ host: 'jump' }, { host: 'inner' }],
      target: { host: 'db.internal', port: 5432 },
      keepaliveIntervalMs: 20000,
      keepaliveCountMax: 3,
    });
    expect(connectParams).toEqual([{ host: '127.0.0.1', port: 40001, database: 'postgres' }]);
    expect(states()).toEqual(['opening', 'sshConnecting', 'sshConnecting', 'connecting', 'ready']);
    tunnel?.emit({ type: 'dropped', error: { code: 'CONNECTION_LOST', message: 'x', retryable: true } });
    tunnel?.emit({ type: 'reconnecting', attempt: 1, delayMs: 1000 });
    tunnel?.emit({ type: 'reconnected' });
    expect(states().slice(-2)).toEqual(['reconnecting', 'ready']);
    await manager.close('conn-1', windowA);
    expect(tunnel?.closed).toBe(true);
  });

  it('prompts the origin for an unknown host key', async () => {
    const { manager, events, prompts } = setup({ config: { ssh: { hops: [hop('jump')] } } });
    events.toOrigin = (origin, event, payload) => {
      if (event === 'prompt.request')
        queueMicrotask(() =>
          prompts.respond(origin, (payload as PromptRequest).promptId, {
            kind: 'hostKey',
            decision: 'acceptOnce',
          }),
        );
    };
    await expect(manager.open('conn-1', windowA)).resolves.toMatchObject({ connectionId: 'conn-1' });
  });

  it('fails with SSH_HOST_KEY_MISMATCH when a hop’s key changed, and closes the tunnel', async () => {
    const { manager, store, states } = setup({ config: { ssh: { hops: [hop('jump')] } } });
    store.knownHosts.add({ host: 'jump', port: 22, keyType: 'ssh-ed25519', fingerprintSha256: 'SHA256:OLD' });
    await expect(manager.open('conn-1', windowA)).rejects.toMatchObject({
      code: 'SSH_HOST_KEY_MISMATCH',
      data: { hop: 0, expected: 'SHA256:OLD', actual: 'SHA256:KEY0' },
    });
    expect(states().at(-1)).toBe('error');
  });

  it('ends in error with the tunnel’s FtError when the tunnel fails', async () => {
    const failWith = { code: 'SSH_TUNNEL_FAILED' as const, message: 'forward refused', retryable: false };
    const { manager, store } = setup({ config: { ssh: { hops: [hop('jump')] } }, ssh: { failWith } });
    store.knownHosts.add({
      host: 'jump',
      port: 22,
      keyType: 'ssh-ed25519',
      fingerprintSha256: 'SHA256:KEY0',
    });
    await expect(manager.open('conn-1', windowA)).rejects.toMatchObject({ code: 'SSH_TUNNEL_FAILED' });
  });
});

describe('connection manager: dialect, structure, tool endpoint', () => {
  it('creates the dialect once', async () => {
    const { manager } = setup();
    await manager.open('conn-1', windowA);
    expect(manager.dialect('conn-1')).toBe(manager.dialect('conn-1'));
    expect(manager.dialect('conn-1').engine).toBe('fake');
  });

  it('caches structure until invalidated, recording introspection', async () => {
    const { manager, events } = setup();
    await manager.open('conn-1', windowA);
    const tab = await manager.session('conn-1', 'tab:t1');
    await tab.execute(fakeSql.generate({ schema: 'public', name: 't' }, 1), run());
    const ref = {
      connectionId: 'conn-1',
      database: 'postgres',
      schema: 'public',
      name: 't',
      kind: 'table' as const,
    };
    const before = events.of('console.entry').length;
    const first = await manager.structure(ref);
    expect(await manager.structure(ref)).toBe(first);
    expect(events.of('console.entry').length).toBe(before + 1);
    runtimeInternals({ connections: manager }).invalidate('conn-1');
    expect(await manager.structure(ref)).not.toBe(first);
  });

  it('gives external tools the tunnel endpoint and the password', async () => {
    const { manager, store } = setup({ config: { ssh: { hops: [hop('jump')] } } });
    store.knownHosts.add({
      host: 'jump',
      port: 22,
      keyType: 'ssh-ed25519',
      fingerprintSha256: 'SHA256:KEY0',
    });
    await manager.open('conn-1', windowA);
    await expect(manager.toolEndpoint('conn-1', null, windowA)).resolves.toMatchObject({
      host: '127.0.0.1',
      port: 40001,
      user: 'alice',
      password: PASSWORD,
      database: 'postgres',
    });
  });

  it('has no info for a closed connection', () => {
    const { manager } = setup();
    expect(manager.info('conn-1')).toBeNull();
    expect(() => manager.dialect('conn-1')).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
  });
});
