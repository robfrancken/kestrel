import type { AuthConfig, ConnectionConfig, TunnelConfig } from '@suite/contracts';
import { createFakeDriver } from '@suite/driver-api';
import { createCoreClient, createMemoryPair } from '@suite/rpc';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createMemoryStore, silentLogger, startCore, type CoreHandle } from '#core/index';
import { connectionConfig, fakeMain } from './fakes';

// WP 4.1 (plan §2.1): v2 fields this core can't honour fail closed. Ignoring them would connect straight to `host`,
// send the stored password instead of a cloud token, or run SQL that still holds its placeholders.

const PASSWORD = 'guard-pw-41';
const TUNNEL: TunnelConfig = {
  kind: 'kubernetes',
  kubeconfig: null,
  context: 'prod',
  namespace: 'data',
  resource: { kind: 'service', name: 'postgres' },
  remotePort: 5432,
};
const AUTH: AuthConfig = { kind: 'awsRdsIam', accessKeyId: null, profile: null, region: 'eu-west-1' };

const handles: CoreHandle[] = [];
afterEach(() => {
  for (const handle of handles.splice(0)) handle.close();
});

function start(config: Partial<ConnectionConfig> = {}) {
  const fake = createFakeDriver({ password: PASSWORD });
  const connect = vi.spyOn(fake.descriptor, 'connect');
  const store = createMemoryStore();
  store.connections.save(connectionConfig(config));
  store.secrets.set('conn-1', 'dbPassword', { ciphertext: `enc:${PASSWORD}`, backend: 'keychain' });
  const core = startCore({
    parentPort: null,
    paths: { dataDir: '/nowhere/data', tempDir: '/nowhere/tmp', logsDir: '/nowhere/logs' },
    store,
    logger: silentLogger,
    validateResults: true,
    drivers: [fake.descriptor],
    main: fakeMain().main,
  });
  handles.push(core);
  const [client, server] = createMemoryPair();
  core.connect(server);
  return { client: createCoreClient(client, { windowId: 'w1', validateResults: true }), connect, store };
}

const draftOf = (config: ReturnType<typeof connectionConfig>) => {
  const { id: _id, order: _order, createdAt: _c, updatedAt: _u, lastUsedAt: _l, ...draft } = config;
  void [_id, _order, _c, _u, _l];
  return draft;
};

describe('v2 guards (WP 4.1)', () => {
  it('refuses to open a connection with a tunnel until WP 5.19', async () => {
    const { client, connect } = start({ tunnel: TUNNEL });
    await expect(client.connections.open({ id: 'conn-1' })).rejects.toMatchObject({
      code: 'UNSUPPORTED',
      data: { reason: 'tunnel' },
    });
    expect(connect).not.toHaveBeenCalled();
    expect(await client.connections.state({ id: 'conn-1' })).toMatchObject({ state: 'closed' });
  });

  it('refuses to test a connection with auth until WP 5.19', async () => {
    const { client, connect } = start();
    await expect(
      client.connections.test({ draft: { ...draftOf(connectionConfig()), auth: AUTH } }),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED', data: { reason: 'auth' } });
    await expect(
      client.connections.test({ draft: { ...draftOf(connectionConfig()), tunnel: TUNNEL } }),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED', data: { reason: 'tunnel' } });
    expect(connect).not.toHaveBeenCalled();
  });

  it('names a conflict before refusing the cloud fields, from test and from save', async () => {
    const { client, connect } = start();
    const hops = [{ alias: 'b', host: null, port: null, user: null, auth: 'agent' as const, keyFile: null }];
    const conflicting = { ...draftOf(connectionConfig()), ssh: { hops }, tunnel: TUNNEL };
    for (const call of [client.connections.test, client.connections.save])
      await expect(call({ draft: conflicting })).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        data: { reason: 'tunnelConflict', field: 'tunnel' },
      });
    expect(connect).not.toHaveBeenCalled();
  });

  it('saves a tunnel and cloud sign-in as they are, for WP 5.19 to use', async () => {
    const { client, store } = start({ tunnel: TUNNEL, auth: AUTH });
    expect(store.connections.get('conn-1')).toMatchObject({ tunnel: TUNNEL, auth: AUTH });
    const saved = await client.connections.save({
      draft: { ...draftOf(connectionConfig()), name: 'again', tunnel: TUNNEL },
    });
    expect(saved.tunnel).toEqual(TUNNEL);
  });

  it('rejects params until WP 5.13, and the session runs nothing', async () => {
    const { client, connect } = start();
    await client.connections.open({ id: 'conn-1' });
    const calls = connect.mock.calls.length;
    const started = vi.fn();
    client.on('query.statementStarted', started);
    await expect(
      client.query.run({
        connectionId: 'conn-1',
        sessionKey: 'tab:t1',
        sql: 'SELECT ?',
        sqlOffset: 0,
        params: { '1': { $t: 'bigint', v: '9007199254740993' } },
      }),
    ).rejects.toMatchObject({
      code: 'UNSUPPORTED',
      message: 'Query parameters are not implemented yet (WP 5.13)',
      data: { reason: 'params' },
    });
    expect(connect.mock.calls.length).toBe(calls);
    expect(started).not.toHaveBeenCalled();
    // An empty params object is no params: the run goes ahead.
    await expect(
      client.query.run({
        connectionId: 'conn-1',
        sessionKey: 'tab:t1',
        sql: 'SELECT 1',
        sqlOffset: 0,
        params: {},
      }),
    ).resolves.toMatchObject({ status: 'started' });
  });
});
