import type { ConnectionConfig } from '@suite/contracts';
import { createFakeDriver, type DriverSession } from '@suite/driver-api';
import { createCoreClient, createMemoryPair, type CoreClient } from '@suite/rpc';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  createMemoryStore,
  silentLogger,
  startCore,
  type CoreHandle,
  type StartCoreOptions,
} from '#core/index';
import { runtimeInternals } from '#core/runtime/internals';
import type { OriginPort } from '#core/services';
import { connectionConfig, fakeMain } from './fakes';

// The runtime's handlers through startCore and a real RPC client, with the core's test seams.

const paths = { dataDir: '/nowhere/data', tempDir: '/nowhere/tmp', logsDir: '/nowhere/logs' };
const handles: CoreHandle[] = [];
afterEach(() => {
  for (const handle of handles.splice(0)) handle.close();
});

function start(options: Partial<StartCoreOptions> = {}): CoreHandle {
  // A memory store by default: these paths don't exist, and the real store opens <dataDir>/suite.db.
  const handle = startCore({
    parentPort: null,
    paths,
    store: createMemoryStore(),
    logger: silentLogger,
    validateResults: true,
    ...options,
  });
  handles.push(handle);
  return handle;
}

function connectWindow(core: CoreHandle, windowId = 'w1'): { client: CoreClient; origin: OriginPort } {
  const [client, server] = createMemoryPair();
  const origin = core.connect(server);
  return { client: createCoreClient(client, { windowId, validateResults: true }), origin };
}

describe('prompts.respond', () => {
  it('answers a prompt sent to the window, and rejects ids it does not own', async () => {
    const core = start();
    const a = connectWindow(core, 'a');
    const b = connectWindow(core, 'b');
    await a.client.drivers.list();
    await b.client.drivers.list();
    const requested = new Promise<string>((resolve) =>
      a.client.on('prompt.request', (request) => resolve(request.promptId)),
    );
    const answer = runtimeInternals(core.services).prompts.ask<'secret'>(a.origin, {
      kind: 'secret',
      connectionId: 'x',
      serverId: null,
      secret: 'dbPassword',
      label: 'Password for u@h',
      canRemember: true,
    });
    const promptId = await requested;
    const response = { kind: 'secret' as const, value: 'pw', remember: false };
    await expect(b.client.prompts.respond({ promptId, response })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await a.client.prompts.respond({ promptId, response });
    await expect(answer).resolves.toEqual(response);
    await expect(a.client.prompts.respond({ promptId, response })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });
});

const PASSWORD = 'handler-pw-55';

/** A core with one FakeDriver connection whose password is stored. */
function startWithConnection(
  options: { switchInSession?: boolean; config?: Partial<ConnectionConfig> } = {},
) {
  const fake = createFakeDriver({ password: PASSWORD, databases: ['postgres', 'other'] });
  const switched: string[] = [];
  const descriptor = options.switchInSession
    ? {
        ...fake.descriptor,
        capabilitiesFor: () => ({ ...fake.descriptor.info.capabilities, databaseSwitchInSession: true }),
        async connect(...args: Parameters<typeof fake.descriptor.connect>) {
          const session: DriverSession = await fake.descriptor.connect(...args);
          session.useDatabase = (name: string) => (switched.push(name), Promise.resolve());
          return session;
        },
      }
    : fake.descriptor;
  const store = createMemoryStore();
  store.connections.save(connectionConfig(options.config));
  store.secrets.set('conn-1', 'dbPassword', { ciphertext: `enc:${PASSWORD}`, backend: 'keychain' });
  const core = start({ store, drivers: [descriptor], main: fakeMain().main });
  return { core, fake, store, switched, ...connectWindow(core) };
}

describe('drivers and ssh handlers', () => {
  it('lists the registered drivers and the ssh config hosts', async () => {
    const { client } = startWithConnection();
    expect((await client.drivers.list()).map((d) => d.engine)).toEqual(['fake']);
    expect(await client.ssh.configHosts()).toEqual([]);
  });
});

describe('connections handlers', () => {
  it('opens, reports state, and closes', async () => {
    const { client } = startWithConnection();
    const states: string[] = [];
    client.on('connection.state', (e) => states.push(e.state));
    expect(await client.connections.state({ id: 'conn-1' })).toEqual({ state: 'closed', error: null });
    await expect(client.connections.open({ id: 'conn-1' })).resolves.toMatchObject({
      connectionId: 'conn-1',
      serverVersion: 'Fake 1.0',
    });
    expect(await client.connections.state({ id: 'conn-1' })).toEqual({ state: 'ready', error: null });
    await client.connections.close({ id: 'conn-1' });
    expect(await client.connections.state({ id: 'conn-1' })).toEqual({ state: 'closed', error: null });
    expect(states).toEqual(['opening', 'connecting', 'ready', 'closed']);
  });

  it('answers NOT_FOUND for unknown connections', async () => {
    const { client } = startWithConnection();
    await expect(client.connections.open({ id: 'nope' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(client.connections.state({ id: 'nope' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(client.connections.close({ id: 'nope' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('reports a failed open as error state', async () => {
    const { client, store } = startWithConnection();
    store.secrets.set('conn-1', 'dbPassword', { ciphertext: 'enc:wrong', backend: 'keychain' });
    await expect(client.connections.open({ id: 'conn-1' })).rejects.toMatchObject({ code: 'AUTH_FAILED' });
    expect(await client.connections.state({ id: 'conn-1' })).toMatchObject({
      state: 'error',
      error: { code: 'AUTH_FAILED' },
    });
  });

  it('tests a draft without saving it', async () => {
    const { client, store } = startWithConnection();
    const { id: _id, ...config } = connectionConfig();
    void _id;
    const result = await client.connections.test({
      draft: { ...config, secrets: { dbPassword: PASSWORD } },
    });
    expect(result).toMatchObject({ ok: true, serverVersion: 'Fake 1.0' });
    expect(store.connections.list()).toHaveLength(1);
  });
});

describe('sessions handlers', () => {
  it('reports a closed session until used, then configures database and schema', async () => {
    const { client } = startWithConnection();
    await client.connections.open({ id: 'conn-1' });
    expect(await client.sessions.state({ connectionId: 'conn-1', sessionKey: 'tab:t1' })).toMatchObject({
      open: false,
      database: 'postgres',
      transaction: 'idle',
      busy: false,
    });
    const events: unknown[] = [];
    client.on('session.state', (e) => events.push(e));
    const state = await client.sessions.configure({
      connectionId: 'conn-1',
      sessionKey: 'tab:t1',
      database: 'other',
    });
    expect(state).toMatchObject({ open: true, database: 'other', schema: 'public', sessionKey: 'tab:t1' });
    expect(await client.sessions.state({ connectionId: 'conn-1', sessionKey: 'tab:t1' })).toMatchObject({
      open: true,
      database: 'other',
    });
    expect(events).toHaveLength(1);
  });

  it('switches the database in place on engines that can', async () => {
    const { client, switched } = startWithConnection({ switchInSession: true });
    await client.connections.open({ id: 'conn-1' });
    await client.sessions.configure({ connectionId: 'conn-1', sessionKey: 'browse', database: 'other' });
    expect(switched).toEqual(['other']);
  });

  it('closes a session, ending its transaction as asked', async () => {
    const { client, core, fake } = startWithConnection();
    await client.connections.open({ id: 'conn-1' });
    const session = await core.services.connections.session('conn-1', 'tab:t1');
    await session.execute('BEGIN', {
      origin: 'editor',
      signal: new AbortController().signal,
      batchSize: 1,
      onColumns: () => undefined,
      onRows: () => Promise.resolve(),
    });
    const sent: string[] = [];
    fake.server.failures.execute = (sql) => (sent.push(sql), null);
    await client.sessions.close({ connectionId: 'conn-1', sessionKey: 'tab:t1', transaction: 'commit' });
    expect(sent).toEqual(['COMMIT']);
    expect(await client.sessions.state({ connectionId: 'conn-1', sessionKey: 'tab:t1' })).toMatchObject({
      open: false,
    });
  });

  it('never accepts an internal session key from a window, and needs an open connection', async () => {
    const { client } = startWithConnection();
    await expect(
      client.sessions.state({ connectionId: 'conn-1', sessionKey: 'meta' as never }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(
      client.sessions.state({ connectionId: 'conn-1', sessionKey: 'browse' }),
    ).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('closes the connection when its only window releases it', async () => {
    const { client, core, origin } = startWithConnection();
    await client.connections.open({ id: 'conn-1' });
    await runtimeInternals(core.services).releaseOrigin(origin);
    expect(core.services.connections.info('conn-1')).toBeNull();
  });

  it("releases a window's connections when its port closes, once no other window holds them", async () => {
    const { core } = startWithConnection();
    const windows = ['a', 'b'].map((windowId) => {
      const [port, server] = createMemoryPair();
      core.connect(server);
      return { port, client: createCoreClient(port, { windowId, validateResults: true }) };
    });
    for (const { client } of windows) await client.connections.open({ id: 'conn-1' });

    windows[0]!.port.close();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(core.services.connections.info('conn-1')).not.toBeNull();

    windows[1]!.port.close();
    await vi.waitFor(() => expect(core.services.connections.info('conn-1')).toBeNull());
  });
});

describe('change events', () => {
  // Review of #496, item 1: one event per tick however many writes, and the next tick's writes are heard again.
  it('writes in one tick broadcast connections.changed once, and later writes again', async () => {
    const store = createMemoryStore();
    const core = start({ store });
    const b = connectWindow(core, 'b');
    await b.client.drivers.list();
    let heard = 0;
    b.client.on('connections.changed', () => heard++);
    store.connections.save(connectionConfig());
    store.secrets.set('conn-1', 'dbPassword', { ciphertext: 'x', backend: 'keychain' });
    await vi.waitFor(() => expect(heard).toBe(1));
    store.connections.delete('conn-1');
    await vi.waitFor(() => expect(heard).toBe(2));
  });

  // Review of #496, item 2: a password remembered while connecting is a write like any other, so every window hears.
  it('a password remembered during connections.open tells another window connections.changed', async () => {
    const fake = createFakeDriver({ password: PASSWORD });
    const store = createMemoryStore();
    store.connections.save(connectionConfig({ secretPolicy: { dbPassword: 'ask' } }));
    const core = start({ store, drivers: [fake.descriptor], main: fakeMain().main });
    const a = connectWindow(core, 'a');
    const b = connectWindow(core, 'b');
    await b.client.drivers.list();
    let heard = 0;
    b.client.on('connections.changed', () => heard++);
    a.client.on('prompt.request', (request) => {
      void a.client.prompts.respond({
        promptId: request.promptId,
        response: { kind: 'secret', value: PASSWORD, remember: true },
      });
    });
    await a.client.connections.open({ id: 'conn-1' });
    expect(store.secrets.get('conn-1', 'dbPassword')).not.toBeNull();
    await vi.waitFor(() => expect(heard).toBeGreaterThan(0));
  });
});
