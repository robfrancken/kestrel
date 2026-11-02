import type { AuthConfig, ConnectionConfig, TunnelConfig } from '@suite/contracts';
import { createFakeDriver } from '@suite/driver-api';
import { createCoreClient, createMemoryPair } from '@suite/rpc';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createMemoryStore, silentLogger, startCore, type CoreHandle } from '#core/index';
import { connectionConfig, fakeMain } from './fakes';

// WP 4.1 (plan §2.1): v2 fields this core can't honour fail closed. Ignoring them would connect straight to `host`,
// or send the stored password instead of a cloud token. WP 5.13 removed the params guard: the core binds them now.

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
const VERIFIED = { mode: 'verify-full', caFile: null, certFile: null, keyFile: null } as const;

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
      // Over TLS, as sign-in needs (2.45.0, authNeedsTls), so the refusal is the cloud one.
      client.connections.test({ draft: { ...draftOf(connectionConfig({ ssl: VERIFIED })), auth: AUTH } }),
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

  it('runs params since WP 5.13 removed the guard; an empty params object is no params', async () => {
    const { client } = start();
    await client.connections.open({ id: 'conn-1' });
    const finished = new Promise<unknown>((resolve) => client.on('query.statementFinished', resolve));
    await expect(
      client.query.run({
        connectionId: 'conn-1',
        sessionKey: 'tab:t1',
        sql: 'SELECT ? AS big',
        sqlOffset: 0,
        params: { '1': { $t: 'bigint', v: '9007199254740993' } },
      }),
    ).resolves.toMatchObject({ status: 'started' });
    await expect(finished).resolves.toMatchObject({ status: 'ok' });
    await expect(
      client.query.run({
        connectionId: 'conn-1',
        sessionKey: 'tab:t2',
        sql: 'SELECT 1',
        sqlOffset: 0,
        params: {},
      }),
    ).resolves.toMatchObject({ status: 'started' });
  });
});
