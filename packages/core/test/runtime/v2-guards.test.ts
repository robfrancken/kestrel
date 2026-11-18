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
  const fake = createFakeDriver({ password: PASSWORD, ...(config.engine ? { engine: config.engine } : {}) });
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
  it('refuses Cloud SQL IAM with TLS to its proxy or a bad instance, and RDS IAM on Redshift, at open and test (WP 5.19 §3.8, B10)', async () => {
    const gcp = {
      kind: 'gcpCloudSqlIam',
      instance: 'shop-prod:europe-west4:shop-db',
      ipType: 'public',
    } as const;
    const plain = { ...VERIFIED, mode: 'disable' } as const;
    const cases: [Partial<ConnectionConfig>, object][] = [
      [
        { engine: 'postgres', ssl: VERIFIED, auth: gcp },
        { code: 'INVALID_INPUT', data: { reason: 'authTlsByProxy', field: 'ssl.mode' } },
      ],
      [
        { engine: 'postgres', ssl: plain, auth: { ...gcp, instance: 'p:r:i' } },
        {
          code: 'INVALID_INPUT',
          data: { reason: 'cloudField', problems: [{ field: 'auth.instance', reason: 'format' }] },
        },
      ],
      [
        { engine: 'redshift', ssl: VERIFIED, auth: AUTH },
        {
          code: 'INVALID_INPUT',
          data: { reason: 'cloudField', problems: [{ field: 'auth', reason: 'engine' }] },
        },
      ],
    ];
    for (const [config, refusal] of cases) {
      const { client, connect } = start(config);
      const name = JSON.stringify(config.auth);
      await expect(client.connections.open({ id: 'conn-1' }), name).rejects.toMatchObject(refusal);
      await expect(
        client.connections.test({ draft: draftOf(connectionConfig(config)) }),
        name,
      ).rejects.toMatchObject(refusal);
      expect(connect, name).not.toHaveBeenCalled();
    }
  });

  it('refuses a stored Postgres row with sign-in over prefer, whose plain-TCP retry would send the token (review of #514, 7)', async () => {
    const prefer = { ...VERIFIED, mode: 'prefer' } as const;
    const { client, connect } = start({ engine: 'postgres', ssl: prefer, auth: AUTH });
    await expect(client.connections.open({ id: 'conn-1' })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'authNeedsTls', field: 'ssl.mode' },
    });
    expect(connect).not.toHaveBeenCalled();
  });

  it('refuses a stored row whose SSM target reads as an option, before anything runs', async () => {
    const ssm: TunnelConfig = {
      kind: 'awsSsm',
      target: '--endpoint-url=x',
      remoteHost: 'db.internal',
      remotePort: 5432,
      profile: null,
      region: 'eu-west-1',
      accessKeyId: null,
    };
    const { client, connect } = start({ tunnel: ssm });
    await expect(client.connections.open({ id: 'conn-1' })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'cloudField', problems: [{ field: 'tunnel.target', reason: 'optionLike' }] },
    });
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

  // WP 5.19 (plan §3.1.4, approval change 3): a cloud field that could become an option or a file is refused at save,
  // test and open, including in a row saved before the checks existed.
  it('refuses a bad cloud field from save and test', async () => {
    const { client, connect } = start();
    const ssm: TunnelConfig = {
      kind: 'awsSsm',
      target: '--endpoint-url=https://evil',
      remoteHost: 'db.internal',
      remotePort: 5432,
      accessKeyId: null,
      profile: null,
      region: null,
    };
    const bad = { ...draftOf(connectionConfig()), tunnel: ssm };
    for (const call of [client.connections.test, client.connections.save])
      await expect(call({ draft: bad })).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        data: { reason: 'cloudField', problems: [{ field: 'tunnel.target', reason: 'optionLike' }] },
      });
    expect(connect).not.toHaveBeenCalled();
  });

  it('refuses a bad cloud field in a row written straight to the store, before anything runs', async () => {
    const { client, connect } = start({
      tunnel: { ...TUNNEL, namespace: 'a b', context: 'prod\n--token=x' },
    });
    await expect(client.connections.open({ id: 'conn-1' })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: {
        reason: 'cloudField',
        problems: [
          { field: 'tunnel.context', reason: 'format' },
          { field: 'tunnel.namespace', reason: 'format' },
        ],
      },
    });
    expect(connect).not.toHaveBeenCalled();
    expect(await client.connections.state({ id: 'conn-1' })).toMatchObject({ state: 'closed' });
  });

  it("checks a stored row's conflicts at open, with its TLS mode", async () => {
    const plain = start({ auth: AUTH });
    await expect(plain.client.connections.open({ id: 'conn-1' })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'authNeedsTls', field: 'ssl.mode' },
    });
    const hops = [{ alias: 'b', host: null, port: null, user: null, auth: 'agent' as const, keyFile: null }];
    const both = start({ ssh: { hops }, tunnel: TUNNEL });
    await expect(both.client.connections.open({ id: 'conn-1' })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'tunnelConflict', field: 'tunnel' },
    });
    expect(plain.connect).not.toHaveBeenCalled();
    expect(both.connect).not.toHaveBeenCalled();
  });

  // WP 5.19 approval change 5: an oss-rdbms token signs in to every Azure server the identity reaches, for about an
  // hour, so Entra sign-in needs verify-full; `require` is enough for RDS IAM, not for Entra.
  it('refuses Entra sign-in below verify-full at open, and lets verify-full past the TLS check', async () => {
    const entra: AuthConfig = { kind: 'azureEntra', tenantId: null, clientId: null, method: 'default' };
    const required = { ...VERIFIED, mode: 'require' } as const;
    const weak = start({ auth: entra, ssl: required });
    await expect(weak.client.connections.open({ id: 'conn-1' })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'authNeedsTls', field: 'ssl.mode' },
    });
    const verified = start({ auth: entra, ssl: VERIFIED });
    const error = await verified.client.connections.open({ id: 'conn-1' }).catch((e: unknown) => e);
    expect(error).not.toMatchObject({ data: { reason: 'authNeedsTls' } });
    expect(weak.connect).not.toHaveBeenCalled();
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
