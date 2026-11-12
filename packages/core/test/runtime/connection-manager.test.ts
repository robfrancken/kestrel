import type { ConnectionConfig, PromptRequest } from '@suite/contracts';
import { createFakeDriver, fakeSql, type DriverDescriptor, type DriverSession } from '@suite/driver-api';
import { createEgressGate, memoryLedgerSink } from '@suite/egress';
import { describe, expect, it, vi } from 'vitest';

import { createConnectionManager } from '#core/runtime/connection-manager';
import { runtimeInternals } from '#core/runtime/internals';
import { createPromptManager } from '#core/runtime/prompts';
import { createSafetyGate } from '#core/runtime/safety';
import { createSecretBroker } from '#core/runtime/secrets';
import { createDriverRegistry } from '#core/server/drivers';
import { createMemoryStore } from '#core/store/memory';
import {
  connectionConfig,
  fakeMain,
  fakeSsh,
  recordingEvents,
  recordingLogger,
  savedGrants,
  windowA,
  windowB,
  type FakeSshOptions,
} from './fakes';
import {
  buildDeps,
  fakeCommand,
  preConnectCommand,
  printing,
  waiting,
  type Respond,
} from './pre-connect/fakes';

/** A write the FakeDriver understands (it refuses writes on a read-only session). */
const write = (n: number): string =>
  `CREATE SCHEMA s${n}\n-- fake:${JSON.stringify({ op: 'createSchema', name: `s${n}` })}`;

const PASSWORD = 'pw-0f9a8e7d-secret';
const noop = { onColumns: () => undefined, onRows: () => Promise.resolve(), batchSize: 10 };
const run = () => ({ ...noop, origin: 'editor' as const, signal: new AbortController().signal });

interface SetupOptions {
  config?: Partial<Omit<ConnectionConfig, 'storedSecrets'>>;
  ssh?: FakeSshOptions;
  maxSessions?: number;
  switchInSession?: boolean;
  /** The database a session reports when it connected without one (the server's default; SQLite's `main`). */
  defaultDatabase?: string;
  /** What the pre-connect command's runs do (the connection needs `config.preConnect`). */
  command?: Respond;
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
  if (options.defaultDatabase) {
    const base = descriptor;
    const defaultDatabase = options.defaultDatabase;
    descriptor = {
      ...base,
      async connect(params, signal) {
        const session: DriverSession = await base.connect(params, signal);
        if (params.database === null) session.currentDatabase = () => Promise.resolve(defaultDatabase);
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
  const secretReads = vi.spyOn(secrets, 'get');
  const ssh = fakeSsh(options.ssh);
  const command = fakeCommand(options.command);
  let clock = 1_000_000;
  const connectParams: { host: string | null; port: number | null; database: string | null }[] = [];
  /** Who each connect signed in as. */
  const signIns: { user: string | null; password: string | null }[] = [];
  const touched: string[] = [];
  const touch = store.connections.touch.bind(store.connections);
  store.connections.touch = (id) => (touched.push(id), touch(id));
  const original = descriptor.connect.bind(descriptor);
  descriptor.connect = (params, signal) => {
    connectParams.push({ host: params.host, port: params.port, database: params.database });
    signIns.push({ user: params.user, password: params.password });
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
    egress: createEgressGate({ sink: memoryLedgerSink() }),
    applicationName: 'App',
    main,
    safety: createSafetyGate({ store }),
    savedGrants: savedGrants(store),
    readFile: () => Promise.reject(new Error('no files')),
    preConnect: { spawn: command.spawn, kill: command.kill, now: () => clock, build: buildDeps() },
  });
  const states = () => events.of('connection.state').map((e) => (e.payload as { state: string }).state);
  return {
    fake,
    store,
    events,
    logger,
    manager,
    ssh,
    switched,
    connectParams,
    signIns,
    touched,
    states,
    prompts,
    command,
    secretReads,
    advance: (ms: number) => (clock += ms),
  };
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

  it('closeEverywhere ends a runtime every window holds, as for a connection sync deleted (WP 5.20)', async () => {
    const { manager, fake, states, store } = setup();
    await manager.open('conn-1', windowA);
    await manager.open('conn-1', windowB);
    store.connections.delete('conn-1');
    await manager.closeEverywhere('conn-1');
    expect(manager.info('conn-1')).toBeNull();
    expect(fake.server.openSessions()).toBe(0);
    expect(states().at(-1)).toBe('closed');
    // Nothing open: nothing to do, even for a connection that no longer exists.
    await expect(manager.closeEverywhere('conn-1')).resolves.toBeUndefined();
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

  it('ends in error with the driver’s SuiteError when connecting fails', async () => {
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

  it('reuses the meta session for the current database when the connection names none (PERF-2, #62)', async () => {
    // SQLite connections, and server connections saved without a database, connect to the default one; the explorer
    // then asks for `meta` on the current database by name. That is the same session, not a second connection.
    const { manager, fake } = setup({ config: { database: null }, defaultDatabase: 'postgres' });
    await manager.open('conn-1', windowA);
    const meta = await manager.session('conn-1', 'meta');
    expect(await manager.session('conn-1', 'meta', { database: 'postgres' })).toBe(meta);
    expect(await manager.session('conn-1', 'meta', { database: null })).toBe(meta);
    expect(fake.server.openSessions()).toBe(1);
    const other = await manager.session('conn-1', 'meta', { database: 'other' });
    expect(other).not.toBe(meta);
    expect(fake.server.openSessions()).toBe(2);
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

  it('switching the connection to read-only reaches its open sessions, and back (C2 gap 18)', async () => {
    const env = setup();
    await env.manager.open('conn-1', windowA);
    const tab = await env.manager.session('conn-1', 'tab:t1');
    await tab.execute(write(0), run());
    const config = env.store.connections.get('conn-1');
    if (!config) throw new Error('no config');
    env.store.connections.save({ ...config, safeMode: 'readOnly' });
    await expect(tab.execute(write(1), run())).rejects.toMatchObject({ code: 'READ_ONLY_VIOLATION' });
    const meta = await env.manager.session('conn-1', 'meta');
    await expect(meta.execute(write(2), run())).rejects.toMatchObject({ code: 'READ_ONLY_VIOLATION' });
    env.store.connections.save({ ...config, safeMode: 'off' });
    await expect(tab.execute(write(3), run())).resolves.toMatchObject({
      command: expect.any(String) as string,
    });
  });

  it('marks "not open" so a window can reopen and retry (C2 gap 2)', async () => {
    const { manager } = setup();
    const notOpen = { code: 'NOT_FOUND', data: { reason: 'notOpen', connectionId: 'conn-1' } };
    await expect(manager.session('conn-1', 'tab:t1')).rejects.toMatchObject(notOpen);
    expect(() => manager.dialect('conn-1')).toThrow(expect.objectContaining(notOpen));
    // An unknown connection is plain NOT_FOUND: there is nothing to reopen.
    expect(() => manager.ready('nope')).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
    let unknown: unknown;
    try {
      manager.ready('nope');
    } catch (error) {
      unknown = error;
    }
    expect((unknown as { data?: unknown }).data).toBeUndefined();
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

  // 02 §5.az: a refusal names the host and port the connection was saved with, not the tunnel's local end.
  it('names the configured host and port when the server refuses, also through a tunnel', async () => {
    const { manager, fake, store } = setup({ config: { ssh: { hops: [hop('jump')] } } });
    store.knownHosts.add({
      host: 'jump',
      port: 22,
      keyType: 'ssh-ed25519',
      fingerprintSha256: 'SHA256:KEY0',
    });
    fake.server.failures.connect = { code: 'CONNECTION_REFUSED', message: 'refused', retryable: true };
    await expect(manager.open('conn-1', windowA)).rejects.toMatchObject({
      code: 'CONNECTION_REFUSED',
      data: { host: 'db.internal', port: 5432 },
    });
  });

  it('ends in error with the tunnel’s SuiteError when the tunnel fails', async () => {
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

// 2.55.0: a connection through a saved Server goes along the Server's route, with the Server's own secrets.
describe('connection manager: through a saved Server', () => {
  const server = {
    name: 'web',
    host: 'web1',
    port: 2222,
    user: 'deploy',
    auth: 'password' as const,
    keyPath: null,
    jumpHosts: [{ ...hop('jump'), auth: 'password' as const }],
    environment: 'production' as const,
    color: null,
    secretPolicy: 'store' as const,
  };
  const known = (store: ReturnType<typeof setup>['store']) => {
    for (const [index, host] of ['jump', 'web1'].entries())
      store.knownHosts.add({
        host,
        port: host === 'web1' ? 2222 : 22,
        keyType: 'ssh-ed25519',
        fingerprintSha256: `SHA256:KEY${index}`,
      });
  };

  it("tunnels through the Server's jump hosts and the Server, reading the Server's secrets", async () => {
    const { manager, ssh, store, connectParams } = setup();
    const { id } = store.servers.insert(server);
    store.connections.save(connectionConfig({ sshServerId: id }));
    store.serverSecrets.set(id, 'password', { ciphertext: 'enc:server-pw', backend: 'keychain' });
    store.serverSecrets.set(id, 'hopPassword:0', { ciphertext: 'enc:jump-pw', backend: 'keychain' });
    store.secrets.set('conn-1', 'sshPassword:1', { ciphertext: 'enc:not-this-one', backend: 'keychain' });
    known(store);
    await manager.open('conn-1', windowA);
    const [tunnel] = ssh.tunnels;
    expect(tunnel?.options).toMatchObject({
      hops: [
        { host: 'jump', port: 22 },
        { host: 'web1', port: 2222, user: 'deploy' },
      ],
      target: { host: 'db.internal', port: 5432 },
    });
    await expect(tunnel?.options.getSecret(0, 'password')).resolves.toBe('jump-pw');
    await expect(tunnel?.options.getSecret(1, 'password')).resolves.toBe('server-pw');
    expect(connectParams).toEqual([{ host: '127.0.0.1', port: 40001, database: 'postgres' }]);
  });

  it('fails with NOT_FOUND when the Server is gone, and never connects directly', async () => {
    const { manager, ssh, store, connectParams, states } = setup();
    store.connections.save(connectionConfig({ sshServerId: 'gone' }));
    await expect(manager.open('conn-1', windowA)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(ssh.tunnels).toEqual([]);
    expect(connectParams).toEqual([]);
    expect(states().at(-1)).toBe('error');
  });

  it('refuses a stored row with its own hops and a Server', async () => {
    const { manager, store, connectParams } = setup();
    const { id } = store.servers.insert(server);
    store.connections.save(connectionConfig({ ssh: { hops: [hop('jump')] }, sshServerId: id }));
    await expect(manager.open('conn-1', windowA)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { field: 'sshServerId' },
    });
    expect(connectParams).toEqual([]);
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

describe('connection manager: lifecycle races (final review)', () => {
  /** Opens with a dbPassword prompt that waits until `answer` is called. */
  function promptingOpen(env: ReturnType<typeof setup>) {
    let answer: () => void = () => undefined;
    env.events.toOrigin = (origin, event, payload) => {
      if (event !== 'prompt.request') return;
      const request = payload as PromptRequest;
      answer = () =>
        env.prompts.respond(origin, request.promptId, { kind: 'secret', value: PASSWORD, remember: false });
    };
    const opened = env.manager.open('conn-1', windowA);
    return { opened, answer: () => answer() };
  }

  it('cancels an open in flight when its only window closes, connecting nowhere (finding 1)', async () => {
    const env = setup({ config: { ssh: { hops: [hop('jump')] }, secretPolicy: { dbPassword: 'ask' } } });
    env.store.knownHosts.add({
      host: 'jump',
      port: 22,
      keyType: 'ssh-ed25519',
      fingerprintSha256: 'SHA256:KEY0',
    });
    const { opened, answer } = promptingOpen(env);
    const settled = opened.catch((error: unknown) => error);
    await vi.waitFor(() => expect(env.ssh.tunnels).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 0));
    const cancelled: unknown[] = [];
    const toOrigin = env.events.toOrigin.bind(env.events);
    env.events.toOrigin = (origin, event, payload) => {
      if (event === 'prompt.cancelled') cancelled.push(payload);
      toOrigin(origin, event, payload);
    };
    await env.manager.close('conn-1', windowA);
    // The password prompt was withdrawn; a late answer finds nothing to answer.
    expect(answer).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
    expect(cancelled).toHaveLength(1);
    expect(await settled).toMatchObject({ code: 'CANCELLED' });
    expect(env.connectParams).toEqual([]);
    expect(env.fake.server.openSessions()).toBe(0);
    expect(env.manager.info('conn-1')).toBeNull();
    expect(env.states().at(-1)).not.toBe('ready');
  });

  it('does not cancel an open in flight when a window that never held it closes', async () => {
    const env = setup({ config: { secretPolicy: { dbPassword: 'ask' } } });
    const { opened, answer } = promptingOpen(env);
    await new Promise((resolve) => setTimeout(resolve, 0));
    await env.manager.close('conn-1', windowB);
    answer();
    await expect(opened).resolves.toMatchObject({ connectionId: 'conn-1' });
  });

  it('reports a changed host key on tunnel reconnect as SSH_HOST_KEY_MISMATCH (finding 2)', async () => {
    const env = setup({ config: { ssh: { hops: [hop('jump')] } } });
    env.store.knownHosts.add({
      host: 'jump',
      port: 22,
      keyType: 'ssh-ed25519',
      fingerprintSha256: 'SHA256:KEY0',
    });
    await env.manager.open('conn-1', windowA);
    const tunnel = env.ssh.tunnels[0];
    const key = {
      host: 'jump',
      port: 22,
      keyType: 'ssh-ed25519',
      keyBase64: 'NEW',
      fingerprintSha256: 'SHA256:NEW',
    };
    await expect(tunnel?.options.verifyHostKey(0, key)).resolves.toBe('reject');
    tunnel?.emit({ type: 'closed' });
    expect(runtimeInternals({ connections: env.manager }).connectionState('conn-1')).toMatchObject({
      state: 'error',
      error: { code: 'SSH_HOST_KEY_MISMATCH' },
    });
  });

  it('closes a connection without waiting for a running statement (finding 3)', async () => {
    const env = setup();
    await env.manager.open('conn-1', windowA);
    const tab = await env.manager.session('conn-1', 'tab:t1');
    const running = tab.execute(fakeSql.sleep(30), run()).catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 10));
    const started = performance.now();
    await env.manager.close('conn-1', windowA);
    expect(performance.now() - started).toBeLessThan(1000);
    expect(env.fake.server.openSessions()).toBe(0);
    void running;
  });

  it('re-applies a configured schema when an evicted tab: session reopens (finding 4)', async () => {
    const env = setup({ maxSessions: 2 });
    await env.manager.open('conn-1', windowA);
    const [create] = (
      await env.manager
        .dialect('conn-1')
        .structure({ kind: 'createSchema', database: null, name: 'staging' }, null)
    ).statements;
    const runtime = runtimeInternals({ connections: env.manager }).connections.ready('conn-1');
    const t1 = await env.manager.session('conn-1', 'tab:t1');
    await t1.execute(create ?? '', run());
    await t1.setSchema('staging');
    runtime.select('tab:t1', t1.database, 'staging');
    await env.manager.session('conn-1', 'tab:t2'); // evicts t1
    expect(t1.state().open).toBe(false);
    const again = await env.manager.session('conn-1', 'tab:t1');
    expect(again.state().schema).toBe('staging');
  });

  it('reopening a connection in error closes the old sessions and keeps other windows’ holds (finding 5)', async () => {
    const env = setup({ config: { ssh: { hops: [hop('jump')] } } });
    env.store.knownHosts.add({
      host: 'jump',
      port: 22,
      keyType: 'ssh-ed25519',
      fingerprintSha256: 'SHA256:KEY0',
    });
    await env.manager.open('conn-1', windowA);
    await env.manager.open('conn-1', windowB);
    await env.manager.session('conn-1', 'tab:t1');
    env.ssh.tunnels[0]?.emit({ type: 'closed' });
    await env.manager.open('conn-1', windowA);
    expect(env.fake.server.openSessions()).toBe(1);
    await env.manager.close('conn-1', windowA);
    expect(env.manager.info('conn-1')).not.toBeNull();
  });

  it('does not leak a session created while the connection closes (finding 6)', async () => {
    const env = setup();
    await env.manager.open('conn-1', windowA);
    env.fake.server.options.latencyMs = 20;
    const creating = env.manager.session('conn-1', 'tab:t1').catch((error: unknown) => error);
    await env.manager.close('conn-1', windowA);
    expect(await creating).toMatchObject({ code: 'NOT_FOUND' });
    expect(env.fake.server.openSessions()).toBe(0);
  });
});

describe('connection manager: pre-connect command (CONN-12)', () => {
  const TOKEN_1 = 'token-1-a8c4';
  const TOKEN_2 = 'token-2-77e0';
  /** A connection whose command prints `outputs` in turn, against a server that accepts the first. */
  function withCommand(
    outputs: string[] = [`${TOKEN_1}\n`, `${TOKEN_2}\n`],
    options: SetupOptions = {},
    command = preConnectCommand(),
  ) {
    const env = setup({
      ...options,
      config: { preConnect: command, ...options.config },
      command: options.command ?? printing(...outputs),
    });
    // The stored password is kept, but not used while the command provides one.
    env.store.secrets.set('conn-1', 'dbPassword', { ciphertext: 'enc:stored-pw', backend: 'keychain' });
    env.fake.server.options.password = TOKEN_1;
    return env;
  }
  const dbPasswordReads = (env: ReturnType<typeof setup>) =>
    env.secretReads.mock.calls.filter(([, key]) => key === 'dbPassword');
  /** The token expired: the server wants the next one, and the last run is old enough to run again. */
  const expire = (env: ReturnType<typeof setup>) => {
    env.fake.server.options.password = TOKEN_2;
    env.advance(30_000);
  };

  it('runs the command before SSH, in state preConnecting', async () => {
    const env = withCommand(undefined, { config: { ssh: { hops: [hop('jump')] } } });
    env.store.knownHosts.add({
      host: 'jump',
      port: 22,
      keyType: 'ssh-ed25519',
      fingerprintSha256: 'SHA256:KEY0',
    });
    await env.manager.open('conn-1', windowA);
    expect(env.states()).toEqual(['opening', 'preConnecting', 'sshConnecting', 'connecting', 'ready']);
    expect(env.command.spawn).toHaveBeenCalledTimes(1);
  });

  it('signs in with the command’s password, without reading the stored one', async () => {
    const env = withCommand();
    await env.manager.open('conn-1', windowA);
    expect(env.states()).toEqual(['opening', 'preConnecting', 'connecting', 'ready']);
    expect(env.signIns).toEqual([{ user: 'alice', password: TOKEN_1 }]);
    expect(dbPasswordReads(env)).toEqual([]);
  });

  it('reads the stored password as before when the output isn’t used', async () => {
    const env = withCommand(['ignored\n'], {}, preConnectCommand({ output: 'none' }));
    env.fake.server.options.password = 'stored-pw';
    await env.manager.open('conn-1', windowA);
    expect(env.command.spawn).toHaveBeenCalledTimes(1);
    expect(dbPasswordReads(env)).toHaveLength(1);
    expect(env.signIns).toEqual([{ user: 'alice', password: 'stored-pw' }]);
  });

  it('signs in as the credentials user for this opening only', async () => {
    const env = withCommand(
      [`{"user":"v-reader-1","password":"${TOKEN_1}"}`],
      {},
      preConnectCommand({ output: 'credentials' }),
    );
    await env.manager.open('conn-1', windowA);
    await env.manager.session('conn-1', 'tab:t1');
    expect(env.signIns).toEqual([
      { user: 'v-reader-1', password: TOKEN_1 },
      { user: 'v-reader-1', password: TOKEN_1 },
    ]);
    // The cancel connection's params (query/runner.ts) sign in the same way.
    const runtime = runtimeInternals({ connections: env.manager }).connections.ready('conn-1');
    await expect(runtime.connector?.params(null)).resolves.toMatchObject({
      user: 'v-reader-1',
      password: TOKEN_1,
    });
    // Never saved: the stored connection keeps its own user.
    expect(env.store.connections.get('conn-1')?.user).toBe('alice');
  });

  it('runs the command once for two sessions opening together after the token expired', async () => {
    const env = withCommand();
    await env.manager.open('conn-1', windowA);
    expire(env);
    const [t1, t2] = await Promise.all([
      env.manager.session('conn-1', 'tab:t1'),
      env.manager.session('conn-1', 'tab:t2'),
    ]);
    expect(t1.state().open && t2.state().open).toBe(true);
    expect(env.command.spawn).toHaveBeenCalledTimes(2);
    expect(env.signIns.slice(-2)).toEqual([
      { user: 'alice', password: TOKEN_2 },
      { user: 'alice', password: TOKEN_2 },
    ]);
  });

  it('re-runs once on AUTH_FAILED and retries the connect once', async () => {
    const env = withCommand();
    await env.manager.open('conn-1', windowA);
    expire(env);
    await env.manager.session('conn-1', 'tab:t1');
    expect(env.command.spawn).toHaveBeenCalledTimes(2);
    expect(env.signIns.slice(1)).toEqual([
      { user: 'alice', password: TOKEN_1 },
      { user: 'alice', password: TOKEN_2 },
    ]);
  });

  it('gives up after one re-run and one retry when the new output fails too', async () => {
    const env = withCommand([`${TOKEN_1}\n`, 'still-wrong\n']);
    await env.manager.open('conn-1', windowA);
    expire(env);
    await expect(env.manager.session('conn-1', 'tab:t1')).rejects.toMatchObject({ code: 'AUTH_FAILED' });
    expect(env.command.spawn).toHaveBeenCalledTimes(2);
    expect(env.signIns).toHaveLength(3);
  });

  it('doesn’t re-run for a second AUTH_FAILED within 30 s of the last run', async () => {
    const env = withCommand([`${TOKEN_1}\n`, `${TOKEN_2}\n`, 'token-3\n']);
    await env.manager.open('conn-1', windowA);
    expire(env);
    await env.manager.session('conn-1', 'tab:t1');
    env.fake.server.options.password = 'token-3';
    env.advance(29_999);
    await expect(env.manager.session('conn-1', 'tab:t2')).rejects.toMatchObject({ code: 'AUTH_FAILED' });
    expect(env.command.spawn).toHaveBeenCalledTimes(2);
    expect(env.signIns).toHaveLength(4);
  });

  it('doesn’t re-run when the output it just produced fails to sign in', async () => {
    const env = withCommand(['wrong\n']);
    await expect(env.manager.open('conn-1', windowA)).rejects.toMatchObject({ code: 'AUTH_FAILED' });
    expect(env.command.spawn).toHaveBeenCalledTimes(1);
    expect(env.states().at(-1)).toBe('error');
  });

  it('renews the token when a dropped session reconnects (meta and tab:)', async () => {
    const env = withCommand([`${TOKEN_1}\n`, `${TOKEN_2}\n`]);
    await env.manager.open('conn-1', windowA);
    const tab = await env.manager.session('conn-1', 'tab:t1');
    const meta = await env.manager.session('conn-1', 'meta');
    expire(env);
    env.fake.server.dropAllSessions();
    await expect(tab.execute('SELECT 1 AS a', run())).resolves.toMatchObject({ returnedRows: true });
    await expect(meta.execute('SELECT 1 AS a', run())).resolves.toMatchObject({ returnedRows: true });
    expect(env.command.spawn).toHaveBeenCalledTimes(2);
    expect(env.signIns.slice(-1)).toEqual([{ user: 'alice', password: TOKEN_2 }]);
  });

  it('runs the command again for a tool endpoint, which gets the fresh password and user', async () => {
    const env = withCommand(
      [`{"user":"v-1","password":"${TOKEN_1}"}`, `{"user":"v-2","password":"${TOKEN_2}"}`],
      {},
      preConnectCommand({ output: 'credentials' }),
    );
    await env.manager.open('conn-1', windowA);
    await expect(env.manager.toolEndpoint('conn-1', null, windowA)).resolves.toMatchObject({
      host: 'db.internal',
      user: 'v-2',
      password: TOKEN_2,
    });
    expect(env.command.spawn).toHaveBeenCalledTimes(2);
  });

  it('runs the command once for a tool endpoint that opens the connection itself', async () => {
    const env = withCommand();
    await expect(env.manager.toolEndpoint('conn-1', null, windowA)).resolves.toMatchObject({
      password: TOKEN_1,
    });
    expect(env.command.spawn).toHaveBeenCalledTimes(1);
  });

  it('gives a tool endpoint the stored password when the output isn’t used, without running again', async () => {
    const env = withCommand(['ignored\n'], {}, preConnectCommand({ output: 'none' }));
    env.fake.server.options.password = 'stored-pw';
    await env.manager.open('conn-1', windowA);
    await expect(env.manager.toolEndpoint('conn-1', null, windowA)).resolves.toMatchObject({
      user: 'alice',
      password: 'stored-pw',
    });
    expect(env.command.spawn).toHaveBeenCalledTimes(1);
  });

  it('cancels the run and kills its tree when the window closes during preConnecting', async () => {
    const env = withCommand([], { command: waiting });
    const settled = env.manager.open('conn-1', windowA).catch((error: unknown) => error);
    await vi.waitFor(() => expect(env.command.children).toHaveLength(1));
    expect(env.states().at(-1)).toBe('preConnecting');
    await env.manager.close('conn-1', windowA);
    expect(await settled).toMatchObject({ code: 'CANCELLED' });
    expect(env.command.kill).toHaveBeenCalledTimes(1);
    expect(env.states().at(-1)).toBe('closed');
    expect(env.connectParams).toEqual([]);
  });

  it.each([
    [
      'a tool’s fresh run',
      (env: ReturnType<typeof setup>) => env.manager.toolEndpoint('conn-1', null, windowA),
    ],
    [
      'an AUTH_FAILED re-run',
      (env: ReturnType<typeof setup>) => {
        expire(env);
        return env.manager.session('conn-1', 'tab:t1');
      },
    ],
  ])('kills %s still running when the connection closes', async (_name, later) => {
    // The opening's run prints the token; the later one runs until it's killed.
    const env = withCommand([], {
      command: (child, run) => (run === 0 ? setImmediate(() => child.finish(0, `${TOKEN_1}\n`)) : undefined),
    });
    await env.manager.open('conn-1', windowA);
    const settled = later(env).catch((error: unknown) => error);
    await vi.waitFor(() => expect(env.command.children).toHaveLength(2));
    expect(env.command.kill).not.toHaveBeenCalled();
    await env.manager.close('conn-1', windowA);
    expect(await settled).toMatchObject({ code: 'CANCELLED', data: { phase: 'preConnect' } });
    expect(env.command.kill).toHaveBeenCalledTimes(1);
    expect(env.command.kill.mock.calls[0]?.[0]).toBe(env.command.children[1]);
  });

  it('fails the open with the command’s error, in state error, connecting nowhere', async () => {
    const env = withCommand([], {
      config: { ssh: { hops: [hop('jump')] } },
      command: (child) => setImmediate(() => child.finish(2, '', 'not signed in')),
    });
    await expect(env.manager.open('conn-1', windowA)).rejects.toMatchObject({
      code: 'TOOL_FAILED',
      data: { phase: 'preConnect', exitCode: 2 },
    });
    expect(env.states().at(-1)).toBe('error');
    expect(env.manager.connectionState('conn-1')).toMatchObject({
      state: 'error',
      error: { code: 'TOOL_FAILED', detail: 'not signed in' },
    });
    expect(env.ssh.tunnels).toEqual([]);
    expect(env.connectParams).toEqual([]);
  });

  it('shows only that a command is set in the debug state, and forgets its output on close', async () => {
    const env = withCommand();
    await env.manager.open('conn-1', windowA);
    const runtime = runtimeInternals({ connections: env.manager }).connections.ready('conn-1');
    expect(env.manager.debugState()).toEqual([expect.objectContaining({ preConnect: true })]);
    expect(JSON.stringify(env.manager.debugState())).not.toContain(TOKEN_1);
    const credentials = runtime.preConnect;
    await env.manager.close('conn-1', windowA);
    expect(credentials?.password()).toBeNull();
    expect(runtime.preConnect).toBeNull();
  });
});
