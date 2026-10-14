import net from 'node:net';

import type {
  ConnectionConfig,
  ConnectionDraft,
  LedgerEntry,
  PromptRequest,
  ServerDraft,
} from '@suite/contracts';
import { createFakeDriver, type DriverDescriptor } from '@suite/driver-api';
import type { EgressGate } from '@suite/egress';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

import { endpointRules } from '../../src/egress';
import { createRuntime } from '../../src/runtime';
import { runtimeInternals } from '../../src/runtime/internals';
import { collectHandlers, loadHandlerModules, type HandlerContext } from '../../src/server/handlers';
import { createDriverRegistry } from '../../src/server/drivers';
import type { CoreServices } from '../../src/services';
import { createMemoryStore } from '../../src/store/memory';
import {
  connectionConfig,
  fakeMain,
  fakeSsh,
  recordingEvents,
  recordingLogger,
  windowA,
  windowB,
} from '../runtime/fakes';

const HANDLERS = collectHandlers(loadHandlerModules());
/** Calls a handler as the core's RPC server would. */
const call = (method: 'connections.save' | 'connections.delete', params: unknown, ctx: HandlerContext) =>
  (HANDLERS.get(method)?.handler as (p: unknown, c: HandlerContext) => Promise<unknown>)(params, ctx);

// Who registers which egress rule (suite principles §3.2), through the real services: a saved connection, an SSH
// first hop, an unsaved draft under connections.test and a Server each get exactly the rule they need, and changing
// or deleting the configuration revokes it.

const PASSWORD = 'egress-rules-pw';

/** A FakeDriver that opens a TCP connection as a real driver would: through ConnectParams.socketFactory. */
function tcpDriver(
  fake: ReturnType<typeof createFakeDriver>,
  connectTo?: { host: string; port: number },
): DriverDescriptor {
  return {
    ...fake.descriptor,
    async connect(params, signal) {
      if (params.socketFactory && params.socketPath === null) {
        const socket = params.socketFactory();
        await new Promise<void>((resolve, reject) => {
          socket.once('connect', () => resolve());
          socket.once('error', reject);
          socket.connect(
            connectTo?.port ?? params.port ?? 5432,
            connectTo?.host ?? params.host ?? 'localhost',
          );
        });
        socket.destroy();
      }
      const inner = { ...params };
      delete inner.socketFactory;
      return fake.descriptor.connect(inner, signal);
    },
  };
}

let connectSpy: MockInstance<net.Socket['connect']>;
beforeEach(() => {
  // No network: every connect Node would make "succeeds" at once.
  connectSpy = vi.spyOn(net.Socket.prototype, 'connect').mockImplementation(function (this: net.Socket) {
    process.nextTick(() => this.emit('connect'));
    return this;
  });
});
afterEach(() => {
  vi.restoreAllMocks();
});

function setup(
  options: {
    config?: Partial<Omit<ConnectionConfig, 'storedSecrets'>>;
    connectTo?: { host: string; port: number };
  } = {},
) {
  const fake = createFakeDriver({ password: PASSWORD, databases: ['postgres'] });
  const store = createMemoryStore();
  store.connections.save(connectionConfig(options.config));
  store.secrets.set('conn-1', 'dbPassword', { ciphertext: `enc:${PASSWORD}`, backend: 'keychain' });
  const ssh = fakeSsh();
  const deps = {
    store,
    main: fakeMain().main,
    drivers: createDriverRegistry([tcpDriver(fake, options.connectTo)]),
    events: recordingEvents(),
    logger: recordingLogger(),
    paths: { dataDir: '/nowhere', tempDir: '/nowhere', logsDir: '/nowhere' },
  };
  const runtime = createRuntime(deps, { ssh });
  const services = { ...deps, ...runtime } as unknown as CoreServices;
  const internals = runtimeInternals(services);
  // Every host key is accepted once.
  const toOrigin = deps.events.toOrigin.bind(deps.events);
  deps.events.toOrigin = (origin, event, payload) => {
    toOrigin(origin, event, payload);
    const request = payload as PromptRequest;
    if (event === 'prompt.request' && request.kind === 'hostKey')
      queueMicrotask(() =>
        internals.prompts.respond(origin, request.promptId, { kind: 'hostKey', decision: 'acceptOnce' }),
      );
  };
  const gate: EgressGate = internals.egress;
  const ctx = (): HandlerContext => ({ services, origin: windowA, signal: new AbortController().signal });
  return { store, ssh, services, internals, gate, ctx, logger: deps.logger };
}

/** connectionConfig()'s connection as a draft, without an id. */
const connectionDraft = (): ConnectionDraft => {
  const config = connectionConfig();
  return {
    name: config.name,
    engine: config.engine,
    groupId: config.groupId,
    color: config.color,
    environment: config.environment,
    safeMode: config.safeMode,
    host: config.host,
    port: config.port,
    socketPath: config.socketPath,
    database: config.database,
    user: config.user,
    file: config.file,
    ssl: config.ssl,
    ssh: config.ssh,
    options: config.options,
    secretPolicy: config.secretPolicy,
  };
};
const tcp = (host: string, port: number) => ({ host, port, protocol: 'tcp' as const });
const rowsFor = (gate: EgressGate, host: string): LedgerEntry[] =>
  gate.ledger().filter((row) => row.host === host);

describe('a saved connection', () => {
  it('opens under a rule for exactly its host and port, and the ledger names it', async () => {
    const { internals, gate } = setup();
    await internals.connections.open('conn-1', windowA);
    expect(gate.isAllowed(tcp('db.internal', 5432))).toBe(true);
    expect(gate.isAllowed(tcp('db.internal', 5433))).toBe(false);
    expect(gate.isAllowed(tcp('other.internal', 5432))).toBe(false);
    expect(rowsFor(gate, 'db.internal')).toEqual([
      expect.objectContaining({
        port: 5432,
        protocol: 'tcp',
        applet: 'database',
        reason: 'database',
        source: { kind: 'connection', id: 'conn-1' },
        count: 1,
        blocked: 0,
        allowed: true,
      }),
    ]);
  });

  it('is refused when its driver reaches for a host nothing configured, and nothing connects there', async () => {
    const { internals, gate, logger } = setup({ connectTo: { host: 'elsewhere.example.com', port: 443 } });
    await expect(internals.connections.open('conn-1', windowA)).rejects.toMatchObject({
      code: 'EGRESS_DENIED',
      data: { host: 'elsewhere.example.com', port: 443, applet: 'database', reason: 'database' },
    });
    expect(connectSpy).not.toHaveBeenCalled();
    expect(rowsFor(gate, 'elsewhere.example.com')).toEqual([
      expect.objectContaining({ blocked: 1, count: 0, allowed: false }),
    ]);
    expect(
      logger.lines.some((line) => line.includes('"level":"error"') && line.includes('elsewhere.example.com')),
    ).toBe(true);
  });

  it('notes a backup tool’s connection to its host on the connection’s row', async () => {
    const { internals, gate } = setup();
    await internals.connections.toolEndpoint('conn-1', null, windowA);
    // The meta session's connection, then the tool's: one row per host and owner, the latest reason shown.
    expect(rowsFor(gate, 'db.internal')).toEqual([expect.objectContaining({ count: 2, reason: 'tool' })]);
  });

  it('loses its rule when it is deleted: the row stays, no longer allowed, and a later connect is refused', async () => {
    const { internals, gate, ctx } = setup();
    await internals.connections.open('conn-1', windowA);
    await call('connections.delete', { id: 'conn-1' }, ctx());
    expect(gate.isAllowed(tcp('db.internal', 5432))).toBe(false);
    expect(rowsFor(gate, 'db.internal')).toEqual([expect.objectContaining({ count: 1, allowed: false })]);
    const socket = gate.socket({
      applet: 'database',
      reason: 'database',
      source: { kind: 'connection', id: 'conn-1' },
    });
    const error = await new Promise((resolve) => {
      socket.once('error', resolve);
      socket.connect(5432, 'db.internal');
    });
    expect(error).toMatchObject({ code: 'EGRESS_DENIED' });
  });

  const edited = (extra: Partial<ConnectionDraft>): ConnectionDraft => ({
    ...connectionDraft(),
    id: 'conn-1',
    ...extra,
  });

  it('keeps serving an open connection whose host is edited, and drops the old host once it closes', async () => {
    const { internals, gate, ctx } = setup();
    await internals.connections.open('conn-1', windowA);
    await call('connections.save', { draft: edited({ name: 'Renamed' }) }, ctx());
    await call('connections.save', { draft: edited({ host: 'new.internal' }) }, ctx());
    // The open runtime still reaches the host it was opened with: new sessions, cancel requests, backups.
    expect(gate.isAllowed(tcp('db.internal', 5432))).toBe(true);
    await expect(internals.connections.session('conn-1', 'tab:after-edit')).resolves.toBeDefined();
    await internals.connections.close('conn-1', windowA);
    expect(gate.isAllowed(tcp('db.internal', 5432))).toBe(false);
    await internals.connections.open('conn-1', windowA);
    expect(gate.isAllowed(tcp('new.internal', 5432))).toBe(true);
    expect(gate.isAllowed(tcp('db.internal', 5432))).toBe(false);
  });

  it('keeps a connection deleted in one window working in the other until that one lets go', async () => {
    const { internals, gate, ctx } = setup();
    await internals.connections.open('conn-1', windowA);
    await internals.connections.open('conn-1', windowB);
    await call('connections.delete', { id: 'conn-1' }, ctx());
    await expect(internals.connections.session('conn-1', 'tab:other-window')).resolves.toBeDefined();
    await internals.connections.close('conn-1', windowB);
    expect(gate.isAllowed(tcp('db.internal', 5432))).toBe(false);
  });

  it('drops the rule of a connection that failed to open as soon as its host is edited', async () => {
    const { internals, gate, ctx } = setup({ connectTo: { host: 'elsewhere.example.com', port: 443 } });
    await expect(internals.connections.open('conn-1', windowA)).rejects.toMatchObject({
      code: 'EGRESS_DENIED',
    });
    expect(gate.isAllowed(tcp('db.internal', 5432))).toBe(true);
    await call('connections.save', { draft: edited({ host: 'new.internal' }) }, ctx());
    expect(gate.isAllowed(tcp('db.internal', 5432))).toBe(false);
  });
});

describe('a connection over SSH', () => {
  const config = {
    ssh: {
      hops: [
        {
          alias: null,
          host: 'bastion.example',
          port: 2222,
          user: 'me',
          auth: 'agent' as const,
          keyFile: null,
        },
        { alias: null, host: 'inner.example', port: 22, user: 'me', auth: 'agent' as const, keyFile: null },
      ],
    },
  };

  it('registers only its resolved first hop, as ssh, and takes hop 1’s socket from the gate', async () => {
    const { internals, gate, ssh } = setup({ config });
    await internals.connections.open('conn-1', windowA);
    expect(gate.isAllowed({ host: 'bastion.example', port: 2222, protocol: 'ssh' })).toBe(true);
    // Hosts reached through the hops aren't connections from this machine.
    expect(gate.isAllowed({ host: 'inner.example', port: 22, protocol: 'ssh' })).toBe(false);
    expect(gate.isAllowed(tcp('db.internal', 5432))).toBe(false);

    const tunnel = ssh.tunnels[0];
    if (!tunnel) throw new Error('no tunnel');
    const socket = await tunnel.options.openSocket(
      { host: 'bastion.example', port: 2222 },
      new AbortController().signal,
    );
    socket.destroy();
    expect(rowsFor(gate, 'bastion.example')).toEqual([
      expect.objectContaining({
        port: 2222,
        protocol: 'ssh',
        reason: 'ssh',
        source: { kind: 'connection', id: 'conn-1' },
      }),
    ]);
    await expect(
      tunnel.options.openSocket({ host: 'inner.example', port: 22 }, new AbortController().signal),
    ).rejects.toMatchObject({ code: 'EGRESS_DENIED' });
    // The driver reached the tunnel's local end: loopback, allowed and not listed.
    expect(gate.ledger().filter((row) => row.host === '127.0.0.1')).toEqual([]);
  });
});

describe('connections.test', () => {
  const draft = (extra: Partial<ConnectionDraft> = {}): ConnectionDraft => ({
    ...connectionDraft(),
    host: 'draft.internal',
    port: 6543,
    secrets: { dbPassword: PASSWORD },
    ...extra,
  });

  it('allows an unsaved draft’s host for the test only', async () => {
    const { internals, gate } = setup();
    const result = await internals.connections.test(draft(), windowA);
    expect(result.ok).toBe(true);
    expect(gate.isAllowed(tcp('draft.internal', 6543))).toBe(false);
    expect(rowsFor(gate, 'draft.internal')).toEqual([
      expect.objectContaining({
        count: 1,
        allowed: false,
        source: { kind: 'connection', id: expect.stringMatching(/^draft:/) as string },
      }),
    ]);
  });

  it('keeps one row per host however often an unsaved draft is tested', async () => {
    const { internals, gate } = setup();
    await internals.connections.test(draft(), windowA);
    await internals.connections.test(draft(), windowA);
    expect(rowsFor(gate, 'draft.internal')).toEqual([expect.objectContaining({ count: 2 })]);
  });

  it('leaves an open connection’s rule alone when that connection is tested', async () => {
    const { internals, gate } = setup();
    await internals.connections.open('conn-1', windowA);
    const result = await internals.connections.test(
      draft({ id: 'conn-1', host: 'db.internal', port: 5432 }),
      windowA,
    );
    expect(result.ok).toBe(true);
    expect(gate.isAllowed(tcp('db.internal', 5432))).toBe(true);
  });
});

describe('a Server', () => {
  const server: ServerDraft = {
    name: 'web-1',
    host: 'web-1.example.com',
    port: 22,
    user: 'deploy',
    auth: 'agent',
    keyPath: null,
    jumpHosts: [
      { alias: null, host: 'jump.example.com', port: 22, user: 'me', auth: 'agent', keyFile: null },
    ],
    environment: 'production',
    color: null,
    secretPolicy: 'store',
  };

  it('opens under a rule for its first hop, with the caller’s applet, and loses it when it changes or goes', async () => {
    const { internals, gate, ssh } = setup();
    const created = internals.servers.create(server);
    await internals.servers.test(created.id, windowA);
    expect(gate.isAllowed({ host: 'jump.example.com', port: 22, protocol: 'ssh' })).toBe(true);
    expect(gate.isAllowed({ host: 'web-1.example.com', port: 22, protocol: 'ssh' })).toBe(false);
    const tested = ssh.sessions[0];
    if (!tested) throw new Error('no session');
    (
      await tested.options.openSocket({ host: 'jump.example.com', port: 22 }, new AbortController().signal)
    ).destroy();

    const session = await internals.servers.open(created.id, windowA, undefined, 'code');
    await session.close();
    const opened = ssh.sessions[1];
    if (!opened) throw new Error('no session');
    (
      await opened.options.openSocket({ host: 'jump.example.com', port: 22 }, new AbortController().signal)
    ).destroy();
    expect(rowsFor(gate, 'jump.example.com').map((row) => [row.applet, row.reason, row.source])).toEqual(
      expect.arrayContaining([
        ['shell', 'server', { kind: 'server', id: created.id }],
        ['code', 'server', { kind: 'server', id: created.id }],
      ]),
    );

    internals.servers.update(created.id, { ...server, jumpHosts: [] });
    expect(gate.isAllowed({ host: 'jump.example.com', port: 22, protocol: 'ssh' })).toBe(false);
    await internals.servers.test(created.id, windowA);
    expect(gate.isAllowed({ host: 'web-1.example.com', port: 22, protocol: 'ssh' })).toBe(true);
    internals.servers.remove(created.id);
    expect(gate.isAllowed({ host: 'web-1.example.com', port: 22, protocol: 'ssh' })).toBe(false);
  });
});

describe('endpointRules', () => {
  it('needs no rule for a Unix socket, a database file or a socket folder given as the host', () => {
    expect(endpointRules({ host: 'db.internal', port: null, socketPath: null, file: null }, 5432)).toEqual([
      { host: 'db.internal', port: 5432, protocol: 'tcp' },
    ]);
    expect(endpointRules({ host: null, port: null, socketPath: '/tmp', file: null }, 5432)).toEqual([]);
    expect(endpointRules({ host: null, port: null, socketPath: null, file: '/x.sqlite' }, null)).toEqual([]);
    expect(
      endpointRules({ host: '/var/run/postgresql', port: 5432, socketPath: null, file: null }, 5432),
    ).toEqual([]);
  });
});
