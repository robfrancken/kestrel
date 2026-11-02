import net from 'node:net';

import type {
  ConnectionConfig,
  ConnectionDraft,
  LedgerEntry,
  PromptRequest,
  ServerDraft,
} from '@suite/contracts';
import { createFakeDriver, type ConnectParams, type DriverDescriptor } from '@suite/driver-api';
import { clickhouseInfo, connectClickhouse } from '@suite/driver-clickhouse';
import { libsqlDescriptor } from '@suite/driver-libsql';
import type { EgressGate } from '@suite/egress';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

import { endpointRules } from '#core/egress';
import { createRuntime } from '#core/runtime';
import { runtimeInternals } from '#core/runtime/internals';
import { collectHandlers, loadHandlerModules, type HandlerContext } from '#core/server/handlers';
import { createDriverRegistry } from '#core/server/drivers';
import type { CoreServices } from '#core/services';
import { createMemoryStore } from '#core/store/memory';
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
      delete inner.fetch;
      return fake.descriptor.connect(inner, signal);
    },
  };
}

/**
 * A FakeDriver that speaks HTTP as a real driver would (WP 5.7): one request through ConnectParams.fetch per
 * connect, to the URL `request` builds from the params, before it signs in.
 */
function httpDriver(
  fake: ReturnType<typeof createFakeDriver>,
  request: (params: ConnectParams) => { url: string; init?: RequestInit },
): DriverDescriptor {
  return {
    ...fake.descriptor,
    async connect(params, signal) {
      if (!params.fetch) throw new Error('The core handed this driver no ConnectParams.fetch');
      const { url, init } = request(params);
      await (await params.fetch(url, init ?? {})).text();
      const inner = { ...params };
      delete inner.fetch;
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
  vi.unstubAllGlobals();
});

function setup(
  options: {
    config?: Partial<Omit<ConnectionConfig, 'storedSecrets'>>;
    connectTo?: { host: string; port: number };
    /** The driver under test; tcpDriver by default. */
    driver?: (fake: ReturnType<typeof createFakeDriver>) => DriverDescriptor;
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
    drivers: createDriverRegistry([options.driver?.(fake) ?? tcpDriver(fake, options.connectTo)]),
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

describe('a connection whose driver speaks HTTP (WP 5.7)', () => {
  const TOKEN = 'tok-3f1c9e';
  const https = (host: string, port: number) => ({ host, port, protocol: 'https' as const });
  /** The network behind the gate's fetch: answers 200 unless a test queues something else. */
  const network = vi.fn<typeof fetch>();
  const sent = (): { url: string; authorization: string | null }[] =>
    network.mock.calls.map(([input, init]) => ({
      url: input instanceof Request ? input.url : String(input),
      authorization: new Headers(init?.headers).get('authorization'),
    }));
  const redirectTo = (location: string, status = 302): Response =>
    new Response(null, { status, headers: { location } });
  const at = (host: string, port: number) => ({ config: { host, port } });
  const fetching = (url: (params: ConnectParams) => string, init?: RequestInit) => ({
    driver: (fake: ReturnType<typeof createFakeDriver>) =>
      httpDriver(fake, (params) => ({ url: url(params), ...(init ? { init } : {}) })),
  });
  const bearer = { headers: { authorization: `Bearer ${TOKEN}` } };

  beforeEach(() => {
    network.mockReset();
    network.mockImplementation(() => Promise.resolve(new Response('ok')));
    vi.stubGlobal('fetch', network);
  });

  it('fetches over https from its own host and port, and the ledger names it as https', async () => {
    const { internals, gate } = setup({
      ...at('db.example.test', 8443),
      ...fetching((p) => `https://${p.host ?? ''}:${p.port ?? 0}/v2`),
    });
    await internals.connections.open('conn-1', windowA);
    expect(sent().map((s) => s.url)).toEqual(['https://db.example.test:8443/v2']);
    expect(gate.isAllowed(https('db.example.test', 8443))).toBe(true);
    expect(gate.isAllowed(https('db.example.test', 8444))).toBe(false);
    expect(gate.isAllowed(https('other.example.test', 8443))).toBe(false);
    expect(rowsFor(gate, 'db.example.test')).toEqual([
      expect.objectContaining({
        port: 8443,
        protocol: 'https',
        reason: 'database',
        source: { kind: 'connection', id: 'conn-1' },
        count: 1,
        allowed: true,
      }),
    ]);
  });

  it('is refused plain http to its own host, before anything is sent', async () => {
    const { internals } = setup({
      ...at('db.example.test', 8080),
      ...fetching((p) => `http://${p.host ?? ''}:${p.port ?? 0}/v2`),
    });
    await expect(internals.connections.open('conn-1', windowA)).rejects.toMatchObject({
      code: 'EGRESS_DENIED',
      data: { host: 'db.example.test', port: 8080 },
    });
    expect(network).not.toHaveBeenCalled();
  });

  it('is refused https to a host the connection doesn’t name, before anything is sent', async () => {
    const { internals } = setup({
      ...at('db.example.test', 443),
      ...fetching(() => 'https://other.example.test/v2'),
    });
    await expect(internals.connections.open('conn-1', windowA)).rejects.toMatchObject({
      code: 'EGRESS_DENIED',
      data: { host: 'other.example.test', port: 443 },
    });
    expect(network).not.toHaveBeenCalled();
  });

  // A 307 or 308 would send the statement's body again, so a database request follows no redirect at all, even to a
  // host the connection names (review of #511).
  it.each([
    ['another host', 'https://other.example.test/v2', 307],
    ['its own host', 'https://db.example.test/elsewhere', 308],
    ['loopback', 'http://localhost:2222/b', 302],
  ])('follows no redirect, to %s', async (_where, location, status) => {
    network.mockResolvedValueOnce(redirectTo(location, status));
    const { internals } = setup({
      ...at('db.example.test', 443),
      ...fetching(() => 'https://db.example.test/v2', { method: 'POST', body: 'SELECT 1', ...bearer }),
    });
    const error = await internals.connections.open('conn-1', windowA).then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toMatchObject({ code: 'IO_ERROR' });
    expect(JSON.stringify(error)).not.toContain(location);
    expect(sent()).toEqual([{ url: 'https://db.example.test/v2', authorization: `Bearer ${TOKEN}` }]);
  });

  // The two HTTP drivers' own connects, their first request answered with a 307 (the ClickHouse descriptor lands
  // with WP 5.5 PR 4, so the fake's stands in around its info and connect).
  const clickhouse = (fake: ReturnType<typeof createFakeDriver>): DriverDescriptor => ({
    ...fake.descriptor,
    info: clickhouseInfo,
    connect: connectClickhouse,
  });
  it.each([
    ['libsql', () => libsqlDescriptor],
    ['clickhouse', clickhouse],
  ] as const)(
    'the %s driver’s request answered with a 307 is sent once, never again',
    async (engine, driver) => {
      network.mockResolvedValueOnce(redirectTo('https://db.example.test/again', 307));
      const { internals } = setup({
        config: {
          engine,
          host: 'db.example.test',
          port: 443,
          database: null,
          ssl: { mode: 'require', caFile: null, certFile: null, keyFile: null },
        },
        driver,
      });
      await expect(internals.connections.open('conn-1', windowA)).rejects.toMatchObject({
        code: expect.any(String) as string,
      });
      // The statement went once, to the connection's host; nothing went where the 307 pointed. (libSQL then closes
      // its stream with a request of its own.)
      const bodies = network.mock.calls.map(([, init]) =>
        typeof init?.body === 'string' ? init.body : new TextDecoder().decode(init?.body as ArrayBuffer),
      );
      expect(bodies.filter((body) => /select/i.test(body))).toHaveLength(1);
      expect(
        sent().every((s) => s.url.startsWith('https://db.example.test/') && !s.url.includes('/again')),
      ).toBe(true);
    },
  );

  it('keeps the URL and the token out of its error and its log', async () => {
    const { internals, logger } = setup({
      ...at('db.example.test', 443),
      ...fetching(() => `https://other.example.test/p/q?authToken=${TOKEN}`, bearer),
    });
    const error = await internals.connections.open('conn-1', windowA).then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toMatchObject({ code: 'EGRESS_DENIED' });
    const text = `${JSON.stringify(error)} ${String((error as Error).message)} ${logger.lines.join('\n')}`;
    for (const secret of ['/p/q', 'authToken', TOKEN]) expect(text).not.toContain(secret);
  });

  it('over an SSH tunnel, allows no host and reaches the tunnel’s loopback end', async () => {
    const { internals, gate } = setup({
      config: {
        host: 'db.example.test',
        port: 8080,
        ssh: {
          hops: [
            { alias: null, host: 'bastion.example', port: 22, user: 'me', auth: 'agent', keyFile: null },
          ],
        },
      },
      ...fetching((p) => `http://${p.host ?? ''}:${p.port ?? 0}/v2`),
    });
    await internals.connections.open('conn-1', windowA);
    expect(sent().map((s) => s.url)).toEqual([expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\/v2$/)]);
    expect(gate.isAllowed(https('db.example.test', 8080))).toBe(false);
    expect(rowsFor(gate, 'db.example.test')).toEqual([]);
  });

  it('allows an unsaved draft’s host over https for its test only', async () => {
    const { internals, gate } = setup(fetching((p) => `https://${p.host ?? ''}:${p.port ?? 0}/v2`));
    const result = await internals.connections.test(
      { ...connectionDraft(), host: 'draft.example.test', port: 8443, secrets: { dbPassword: PASSWORD } },
      windowA,
    );
    expect(result.ok).toBe(true);
    expect(sent().map((s) => s.url)).toEqual(['https://draft.example.test:8443/v2']);
    expect(gate.isAllowed(https('draft.example.test', 8443))).toBe(false);
    expect(rowsFor(gate, 'draft.example.test')).toEqual([
      expect.objectContaining({ protocol: 'https', count: 1, allowed: false }),
    ]);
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
  it('allows the host and port over TCP and HTTPS, the two ways a driver reaches it (WP 5.7)', () => {
    expect(endpointRules({ host: 'db.internal', port: null, socketPath: null, file: null }, 5432)).toEqual([
      { host: 'db.internal', port: 5432, protocol: 'tcp' },
      { host: 'db.internal', port: 5432, protocol: 'https' },
    ]);
  });

  it('needs no rule for a Unix socket, a database file or a socket folder given as the host', () => {
    expect(endpointRules({ host: null, port: null, socketPath: '/tmp', file: null }, 5432)).toEqual([]);
    expect(endpointRules({ host: null, port: null, socketPath: null, file: '/x.sqlite' }, null)).toEqual([]);
    expect(
      endpointRules({ host: '/var/run/postgresql', port: 5432, socketPath: null, file: null }, 5432),
    ).toEqual([]);
  });
});
