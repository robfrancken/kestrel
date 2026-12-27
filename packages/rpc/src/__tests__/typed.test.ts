import {
  CONTRACT_VERSION,
  CORE_METHODS,
  defaultSettings,
  type ConnectionConfig,
  suiteError,
  isSuiteError,
  type ResultOf,
  type Settings,
} from '@suite/contracts';
import { afterEach, describe, expect, expectTypeOf, it } from 'vitest';

import { createRpcClient } from '../client';
import { createMemoryPair, type RpcTransport } from '../transport';
import {
  createCoreClient,
  createCoreServer,
  createMainClient,
  createMainServer,
  createBridgeClient,
  createBridgeServer,
  type CoreClient,
} from '../typed';

// The real catalogs through the typed helpers. The expectTypeOf checks run under `pnpm typecheck`.
describe('typed helpers', () => {
  const open: RpcTransport[] = [];
  afterEach(() => {
    for (const transport of open.splice(0)) transport.close();
  });
  const pair = (): [RpcTransport, RpcTransport] => {
    const ends = createMemoryPair();
    open.push(...ends);
    return ends;
  };

  it('serves the core catalog: implemented methods answer, the rest are UNSUPPORTED', async () => {
    const [clientSide, serverSide] = pair();
    const server = createCoreServer({
      handlers: {
        'settings.get': () => defaultSettings(),
        'connections.get': ({ id }) => {
          throw suiteError('NOT_FOUND', `No connection ${id}`);
        },
        'connections.external.detect': () => ({
          sources: [{ source: 'tableplus', status: 'notFound', found: false, path: null, count: null }],
        }),
      },
      validateResults: true,
    });
    server.connect(serverSide);
    const core = createCoreClient(clientSide, { windowId: 'main', validateResults: true });

    await expect(core.settings.get()).resolves.toEqual(defaultSettings());
    await expect(core.connections.external.detect()).resolves.toEqual({
      sources: [{ source: 'tableplus', status: 'notFound', found: false, path: null, count: null }],
    });
    await expect(core.drivers.list()).rejects.toMatchObject({ code: 'UNSUPPORTED' });
    await expect(core.connections.get({ id: 'c1' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(core.connections.get({ id: 42 } as never)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  it('serves main.* for the core', async () => {
    const [clientSide, serverSide] = pair();
    createMainServer({
      handlers: { 'main.secrets.status': () => ({ available: true, backend: 'keychain', weak: false }) },
    }).connect(serverSide);
    const main = createMainClient(clientSide);
    await expect(main.main.secrets.status()).resolves.toEqual({
      available: true,
      backend: 'keychain',
      weak: false,
    });
    await expect(main.main.secrets.encrypt({ plaintext: 'x' })).rejects.toMatchObject({
      code: 'UNSUPPORTED',
    });
  });

  it('serves bridge.* to suite-mcp, and nothing of the core catalog (WP 5.18)', async () => {
    const [clientSide, serverSide] = pair();
    const nonce = 'N'.repeat(43);
    createBridgeServer({
      handlers: { 'bridge.hello': () => ({ nonce, proof: 'P'.repeat(43) }) },
    }).connect(serverSide);
    const bridge = createBridgeClient(clientSide);
    await expect(bridge.bridge.hello({ nonce })).resolves.toEqual({ nonce, proof: 'P'.repeat(43) });
    await expect(bridge.bridge.connections()).rejects.toMatchObject({ code: 'UNSUPPORTED' });
    // A client speaking the core's catalog over the same kind of socket reaches nothing.
    const [otherClient, otherServer] = pair();
    createBridgeServer({ handlers: {} }).connect(otherServer);
    await expect(createCoreClient(otherClient).connections.list()).rejects.toMatchObject({
      code: 'UNSUPPORTED',
    });
  });

  it('refuses a catalog whose namespace collides with a client control', () => {
    const [clientSide] = pair();
    let error: unknown;
    try {
      createRpcClient({
        transport: clientSide,
        methods: { 'on.something': CORE_METHODS['app.info'] },
        events: {},
        contractVersion: CONTRACT_VERSION,
      });
    } catch (caught) {
      error = caught;
    }
    expect(isSuiteError(error)).toBe(true);
    expect(error).toMatchObject({ code: 'INTERNAL' });
    expect((error as { message: string }).message).toMatch(/collides/);
  });

  it('types the proxy from the catalog', () => {
    expectTypeOf<CoreClient['settings']['get']>().returns.resolves.toEqualTypeOf<Settings>();
    expectTypeOf<CoreClient['connections']['list']>().returns.resolves.toEqualTypeOf<
      ResultOf<typeof CORE_METHODS, 'connections.list'>
    >();
    expectTypeOf<ResultOf<typeof CORE_METHODS, 'connections.list'>['connections']>().branded.toEqualTypeOf<
      ConnectionConfig[]
    >();
    // Methods without params take none; methods with params require them.
    expectTypeOf<CoreClient['drivers']['list']>().parameter(0).toEqualTypeOf<undefined>();
    expectTypeOf<CoreClient['connections']['get']>().parameter(0).toEqualTypeOf<{ id: string }>();
    expectTypeOf<CoreClient['on']>()
      .parameter(0)
      .toEqualTypeOf<
        | 'settings.changed'
        | 'connection.state'
        | 'session.state'
        | 'schema.invalidated'
        | 'console.entry'
        | 'projects.changed'
        | 'servers.changed'
        | 'themes.changed'
        | 'timeline.appended'
        | 'notification.posted'
        | 'accounts.changed'
        | 'review.sessions.changed'
        | 'review.findings.changed'
        | 'review.browser.changed'
        | 'prompt.request'
        | 'prompt.cancelled'
        | 'query.statementStarted'
        | 'query.statementProgress'
        | 'query.resultOpened'
        | 'query.resultProgress'
        | 'query.statementFinished'
        | 'query.runFinished'
        | 'job.progress'
        | 'job.finished'
        | 'code.run.event'
        | 'code.run.finished'
        | 'sites.changed'
        | 'sites.state'
        | 'sites.log'
        | 'sites.branches.progress'
        | 'sites.branches.finished'
        | 'sites.images.progress'
        | 'sites.images.finished'
        | 'sites.managed.progress'
        | 'sites.native.changed'
        | 'sites.system.changed'
        | 'accounts.signIn.changed'
        | 'deploy.run.changed'
        | 'deploy.run.output'
        | 'deploy.run.step'
        | 'deploy.job.changed'
        | 'deploy.job.step'
        | 'deploy.job.output'
        | 'deploy.provision.changed'
        | 'deploy.smoke.changed'
        | 'deploy.logs.lines'
        | 'capture.requests.added'
        | 'snapshots.changed'
        | 'mcp.changed'
        | 'mcp.activity'
        | 'ai.changed'
        | 'ai.delta'
        | 'ai.finished'
        | 'sync.changed'
        | 'plugins.changed'
        | 'plugins.progress'
        | 'connections.changed'
        | 'connections.proposals.changed'
        | 'savedQueries.changed'
        | 'monitor.server.changed'
        | 'monitor.health.sample'
        | 'monitor.logs.appended'
        | 'monitor.errors.changed'
        | 'monitor.alert.changed'
        | 'monitor.scan.changed'
        | 'monitor.reboot.changed'
      >();
    expectTypeOf<Parameters<Parameters<CoreClient['on']>[1]>[0]>().not.toBeAny();
    expectTypeOf<CoreClient>().not.toHaveProperty('nope');
  });
});
