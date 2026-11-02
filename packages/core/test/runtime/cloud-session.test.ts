import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { AuthConfig, ConnectionConfig, ConnectionState, TunnelConfig } from '@suite/contracts';
import { createFakeDriver } from '@suite/driver-api';
import { createCoreClient, createMemoryPair } from '@suite/rpc';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createMemoryStore,
  silentLogger,
  startCore,
  type AppStore,
  type CoreHandle,
  type Logger,
} from '#core/index';
import { cloudSignIn } from '#core/runtime/cloud-session';
import { createSqliteStore } from '#core/store/sqlite';
import { pgConnectionArgs } from '#core/transfer/backup/postgres';
import { pgEnvironment } from '#core/transfer/tools/secrets';
import { entraEgressRules } from '#core/auth/azure-entra';
import { ConnectionRuntime } from '#core/runtime/connection-runtime';
import { firstHopSockets } from '#core/runtime/tunnel';
import { runtimeInternals } from '#core/runtime/internals';
import { connectionConfig, fakeMain } from './fakes';

// WP 5.19 §3.8 (PR 6): opening a connection through a cloud tunnel and with cloud sign-in, over the cloud tool fakes
// (plan §3.11) and a fake driver. The open's rules go in one `allow`; the token is minted before connecting, reused by
// later sessions, minted again once after a refused sign-in, and forgotten on close.

const posix = process.platform !== 'win32';
const BIN = path.join(import.meta.dirname, '..', 'tunnels', 'fixtures', 'bin');
const TOKEN =
  'db.example.com:5432/?Action=connect&DBUser=alice&X-Amz-Date=20991231T000000Z&X-Amz-Expires=900&X-Amz-Signature=feed';
const VERIFIED = { mode: 'verify-full', caFile: null, certFile: null, keyFile: null } as const;
const SSM: TunnelConfig = {
  kind: 'awsSsm',
  target: 'i-0123456789abcdef0',
  remoteHost: 'db.internal',
  remotePort: 5432,
  accessKeyId: null,
  profile: null,
  region: 'eu-west-1',
};
const KUBE: TunnelConfig = {
  kind: 'kubernetes',
  kubeconfig: null,
  context: 'staging',
  namespace: 'data',
  resource: { kind: 'service', name: 'postgres' },
  remotePort: 5432,
};
const RDS: AuthConfig = { kind: 'awsRdsIam', accessKeyId: null, profile: null, region: 'eu-west-1' };
const ENTRA: AuthConfig = {
  kind: 'azureEntra',
  tenantId: '11111111-2222-3333-4444-555555555555',
  clientId: '99999999-8888-7777-6666-555555555555',
  method: 'clientSecret',
};

let temp = '';
const handles: CoreHandle[] = [];
beforeEach(() => {
  temp = mkdtempSync(path.join(tmpdir(), 'suite-cloud-session-'));
  vi.stubEnv('FAKE_CLOUD_LOG', path.join(temp, 'runs.jsonl'));
  vi.stubEnv('FAKE_CLOUD_TOKEN', TOKEN);
  vi.stubEnv('FAKE_CLOUD_UPSTREAM', '9');
});
afterEach(() => {
  for (const handle of handles.splice(0)) handle.close();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(temp, { recursive: true, force: true });
});

/** The fakes' runs, by command: `start-session`, `generate-db-auth-token`, `port-forward` … */
function runs(command: string): number {
  let text: string;
  try {
    text = readFileSync(path.join(temp, 'runs.jsonl'), 'utf8');
  } catch {
    return 0;
  }
  return text
    .split('\n')
    .filter(Boolean)
    .filter((line) => (JSON.parse(line) as { argv: string[] }).argv.includes(command)).length;
}

function start(
  config: Partial<ConnectionConfig>,
  password: string | null = TOKEN,
  store: AppStore = createMemoryStore(),
  logger: Logger = silentLogger,
) {
  const fake = createFakeDriver({ engine: 'postgres', password });
  const connect = vi.spyOn(fake.descriptor, 'connect');
  store.connections.save(connectionConfig({ engine: 'postgres', ssl: VERIFIED, ...config }));
  store.secrets.set('conn-1', 'cloudSecret', { ciphertext: 'enc:entra-secret', backend: 'keychain' });
  store.settings.set('connections.awsCliPath', path.join(BIN, 'aws'));
  store.settings.set('connections.ssmPluginPath', path.join(BIN, 'session-manager-plugin'));
  store.settings.set('connections.kubectlPath', path.join(BIN, 'kubectl'));
  const { main } = fakeMain();
  const core = startCore({
    parentPort: null,
    paths: { dataDir: '/nowhere/data', tempDir: '/nowhere/tmp', logsDir: '/nowhere/logs' },
    store,
    logger,
    validateResults: true,
    drivers: [fake.descriptor],
    main,
  });
  handles.push(core);
  const [client, server] = createMemoryPair();
  const origin = core.connect(server);
  const states: ConnectionState[] = [];
  const rpc = createCoreClient(client, { windowId: 'w1', validateResults: true });
  const stateEvents: unknown[] = [];
  rpc.on('connection.state', (event) => {
    states.push(event.state);
    stateEvents.push(event);
  });
  const internals = runtimeInternals(core.services);
  return { client: rpc, connect, store, states, stateEvents, internals, origin, core };
}

describe.skipIf(!posix)('a connection through a cloud tunnel and with cloud sign-in', () => {
  it('opens through tunnelConnecting and signingIn, connecting to the tunnel’s local end with the token', async () => {
    const { client, connect, states, internals } = start({ tunnel: SSM, auth: RDS });
    await client.connections.open({ id: 'conn-1' });
    expect(states).toEqual(
      expect.arrayContaining(['opening', 'tunnelConnecting', 'signingIn', 'connecting', 'ready']),
    );
    expect(states.indexOf('tunnelConnecting')).toBeLessThan(states.indexOf('signingIn'));
    const params = connect.mock.calls[0]?.[0];
    const runtime = internals.connections.ready('conn-1');
    expect(params).toMatchObject({
      host: '127.0.0.1',
      port: runtime.tunnel?.localPort,
      password: TOKEN,
      cloudToken: 'awsRdsIam',
    });
    expect(runs('start-session')).toBe(1);
    expect(runs('generate-db-auth-token')).toBe(1);
  });

  it('shares one tunnel and one token between two windows and later sessions', async () => {
    const { client, core } = start({ tunnel: SSM, auth: RDS });
    await client.connections.open({ id: 'conn-1' });
    const [second, server] = createMemoryPair();
    core.connect(server);
    await createCoreClient(second, { windowId: 'w2', validateResults: true }).connections.open({
      id: 'conn-1',
    });
    await runtimeInternals(core.services).connections.session('conn-1', 'tab:2');
    expect(runs('start-session')).toBe(1);
    expect(runs('generate-db-auth-token')).toBe(1);
  });

  it('mints once more and retries once after a refused token, then surfaces it with the hint', async () => {
    const { client, connect } = start({ auth: RDS }, 'not-the-token');
    const error = (await client.connections.open({ id: 'conn-1' }).catch((e: unknown) => e)) as {
      message: string;
    };
    expect(error).toMatchObject({ code: 'AUTH_FAILED', hint: expect.stringContaining('rds_iam') as string });
    // The driver's own message survives the hint (review of #522, 2).
    expect(error.message).toMatch(/password authentication failed/);
    expect(connect).toHaveBeenCalledTimes(2);
    expect(runs('generate-db-auth-token')).toBe(2);
  });

  it('closes the tunnel’s tree and forgets the token on close', async () => {
    const { client, internals, store } = start({ tunnel: SSM, auth: RDS });
    await client.connections.open({ id: 'conn-1' });
    const runtime = internals.connections.ready('conn-1');
    const tokens = runtime.tokens;
    const forget = vi.spyOn(tokens!, 'forget');
    expect(store.trackedProcesses.list()).not.toEqual([]);
    await client.connections.close({ id: 'conn-1' });
    expect(forget).toHaveBeenCalledWith('conn-1');
    expect(runtime.tunnel).toBeNull();
    await vi.waitFor(() => expect(store.trackedProcesses.list()).toEqual([]), { timeout: 5_000 });
    await client.connections.open({ id: 'conn-1' });
    expect(runs('generate-db-auth-token')).toBe(2);
  });

  it('puts the tunnel’s hosts and Entra’s in one allow, and a start only notes its hosts', async () => {
    const { client, internals } = start({ tunnel: KUBE, auth: ENTRA });
    const allowFor = vi.spyOn(internals.egress, 'allowFor');
    const noteUse = vi.spyOn(internals.egress, 'noteUse');
    // No network: Entra's POST is refused before it leaves.
    vi.spyOn(internals.egress, 'fetch').mockRejectedValue(new Error('no network in tests'));
    await client.connections.open({ id: 'conn-1' }).catch(() => undefined);
    const mine = allowFor.mock.calls.filter(
      ([owner, rules]) => 'id' in owner && owner.id === 'conn-1' && rules.length > 0,
    );
    expect(mine).toHaveLength(1);
    expect(mine[0]?.[1].map((rule) => `${rule.host}:${rule.port}`)).toEqual([
      'staging.k8s.example.com:6443',
      'login.microsoftonline.com:443',
    ]);
    expect(noteUse).toHaveBeenCalledWith(
      expect.objectContaining({ host: 'staging.k8s.example.com', port: 6443 }),
      expect.objectContaining({ reason: 'tunnel' }),
    );
  });

  it('puts the endpoint and Entra’s host in one allow for a direct connection', async () => {
    const { client, internals } = start({ auth: ENTRA });
    const allowFor = vi.spyOn(internals.egress, 'allowFor');
    vi.spyOn(internals.egress, 'fetch').mockRejectedValue(new Error('no network in tests'));
    await client.connections.open({ id: 'conn-1' }).catch(() => undefined);
    const mine = allowFor.mock.calls.filter(
      ([owner, rules]) => 'id' in owner && owner.id === 'conn-1' && rules.length > 0,
    );
    expect(mine).toHaveLength(1);
    expect(mine[0]?.[1].map((rule) => `${rule.host}:${rule.port ?? ''}:${rule.protocol}`)).toEqual([
      'db.internal:5432:tcp',
      'db.internal:5432:https',
      'login.microsoftonline.com:443:https',
    ]);
  });

  it('tests an edited draft with a token of its own, neither reusing nor dropping the open one', async () => {
    const { client, internals } = start({ auth: RDS });
    await client.connections.open({ id: 'conn-1' });
    const tokens = internals.connections.ready('conn-1').tokens!;
    const forget = vi.spyOn(tokens, 'forget');
    const invalidate = vi.spyOn(tokens, 'invalidate');
    const saved = connectionConfig({ engine: 'postgres', ssl: VERIFIED, auth: RDS });
    const { id: _id, order: _o, createdAt: _c, updatedAt: _u, lastUsedAt: _l, ...draft } = saved;
    void [_id, _o, _c, _u, _l];
    const result = await client.connections.test({ draft: { ...draft, id: 'conn-1', name: 'edited' } });
    expect(result.ok).toBe(true);
    expect(runs('generate-db-auth-token')).toBe(2);
    expect(forget).not.toHaveBeenCalled();
    expect(invalidate).not.toHaveBeenCalled();
    await internals.connections.session('conn-1', 'tab:9');
    expect(runs('generate-db-auth-token')).toBe(2);
  });

  it('gives Postgres tools a token, and refuses MySQL and MariaDB backups with sign-in (approval change 6)', async () => {
    const pg = start({ auth: RDS });
    await pg.client.connections.open({ id: 'conn-1' });
    const endpoint = await pg.internals.connections.toolEndpoint('conn-1', null, pg.origin);
    expect(endpoint.password).toBe(TOKEN);
    for (const engine of ['mysql', 'mariadb'] as const) {
      const other = start({ engine, auth: RDS });
      await expect(
        other.internals.connections.toolEndpoint('conn-1', null, other.origin),
      ).rejects.toMatchObject({
        code: 'UNSUPPORTED',
        message: expect.stringMatching(/^Backup, restore, snapshots and copies/) as string,
        data: { reason: 'auth' },
      });
    }
  });
});

describe.skipIf(!posix)('review of #522', () => {
  it('keeps a sign-in’s own refusal and its hint on a later session, asking Entra once (item 3)', async () => {
    const jwt = 'eyJhbGciOiJub25lIn0.eyJzdWIiOiJ4In0.c2ln';
    const { client, internals } = start({ auth: ENTRA }, jwt);
    let answers = 0;
    const fetch = vi.spyOn(internals.egress, 'fetch').mockImplementation(() => {
      answers++;
      return Promise.resolve(
        answers === 1
          ? new Response(JSON.stringify({ access_token: jwt, expires_in: 3600 }), { status: 200 })
          : new Response(JSON.stringify({ error_description: 'AADSTS7000215: Invalid client secret.' }), {
              status: 401,
            }),
      );
    });
    await client.connections.open({ id: 'conn-1' });
    internals.connections.ready('conn-1').tokens?.invalidate('conn-1');
    await expect(internals.connections.session('conn-1', 'tab:2')).rejects.toMatchObject({
      code: 'AUTH_FAILED',
      hint: 'The client secret is wrong or expired.',
    });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('gives Postgres tools the server’s name for TLS and the tunnel’s address to connect to (item 5)', async () => {
    const { client, internals, origin } = start({ tunnel: SSM, auth: RDS });
    await client.connections.open({ id: 'conn-1' });
    const endpoint = await internals.connections.toolEndpoint('conn-1', null, origin);
    expect(endpoint).toMatchObject({ host: '127.0.0.1', tlsHost: 'db.internal' });
    expect(pgEnvironment(endpoint, 'j1')).toMatchObject({ PGHOSTADDR: '127.0.0.1' });
    expect(pgConnectionArgs(endpoint, null)[0]).toBe('--host=db.internal');
    const direct = start({ auth: RDS });
    await direct.client.connections.open({ id: 'conn-1' });
    const plain = await direct.internals.connections.toolEndpoint('conn-1', null, direct.origin);
    expect(plain.tlsHost ?? null).toBeNull();
    expect(pgEnvironment(plain, 'j1')['PGHOSTADDR']).toBeUndefined();
  });

  it('leaks the token nowhere: steps, state events, logs, debug state, the store’s bytes or argv (item 6)', async () => {
    const file = path.join(temp, 'suite.db');
    const lines: unknown[] = [];
    const log = (...args: unknown[]) => void lines.push(args);
    const store = createSqliteStore(file);
    const { client, internals, stateEvents } = start({ tunnel: SSM, auth: RDS }, TOKEN, store, {
      error: log,
      warn: log,
      info: log,
      debug: log,
    });
    await client.connections.open({ id: 'conn-1' });
    const debug = JSON.stringify(internals.debugState());
    const saved = connectionConfig({ engine: 'postgres', ssl: VERIFIED, tunnel: SSM, auth: RDS });
    const { id: _id, order: _o, createdAt: _c, updatedAt: _u, lastUsedAt: _l, ...draft } = saved;
    void [_id, _o, _c, _u, _l];
    const tested = await client.connections.test({ draft: { ...draft, id: 'conn-1' } });
    await client.connections.close({ id: 'conn-1' });
    const signature = 'X-Amz-Signature=feed';
    expect(tested.ok).toBe(true);
    for (const [where, text] of [
      ['steps', JSON.stringify(tested.steps)],
      ['state events', JSON.stringify(stateEvents)],
      ['logs', JSON.stringify(lines)],
      ['debug state', debug],
      ['argv', readFileSync(path.join(temp, 'runs.jsonl'), 'utf8')],
    ] as const)
      expect(text, where).not.toContain(signature);
    store.close();
    expect(readFileSync(file).includes(Buffer.from(signature)), 'the store’s bytes').toBe(false);
  });

  it('reads the secret for a mint with that mint’s signal, which forget aborts (item 7)', async () => {
    const signals: AbortSignal[] = [];
    const tokens = cloudSignIn(
      { store: createMemoryStore(), main: fakeMain().main, egress: {} as never, logger: silentLogger },
      {
        secret: (signal) => {
          signals.push(signal);
          return new Promise(() => undefined);
        },
        grant: { purpose: () => ({}) as never, allow: () => undefined, end: () => undefined },
        defaultPort: 5432,
        windowId: null,
      },
    );
    const keyed = connectionConfig({
      engine: 'postgres',
      ssl: VERIFIED,
      auth: { ...RDS, accessKeyId: 'AKIAIOSFODNN7EXAMPLE' },
    }) as ConnectionConfig;
    void tokens.token(keyed, { origin: null, signal: new AbortController().signal }).catch(() => undefined);
    await vi.waitFor(() => expect(signals).toHaveLength(1));
    expect(signals[0]?.aborted).toBe(false);
    tokens.forget('conn-1');
    expect(signals[0]?.aborted).toBe(true);
  });
});

describe('serverKey', () => {
  it('changes with the tunnel or the sign-in, so editing either reopens the connection', () => {
    const descriptor = createFakeDriver().descriptor;
    const events = { broadcast: () => undefined } as never;
    const key = (config: Partial<ConnectionConfig>) =>
      new ConnectionRuntime({
        config: connectionConfig(config) as ConnectionConfig,
        descriptor,
        events,
        logger: silentLogger,
      }).serverKey();
    expect(key({ tunnel: SSM })).not.toBe(key({}));
    expect(key({ tunnel: SSM })).not.toBe(key({ tunnel: { ...SSM, target: 'i-other' } }));
    expect(key({ auth: RDS })).not.toBe(key({}));
  });
});

describe('firstHopSockets', () => {
  it('puts Entra’s host in the first hop’s one allow, for SSH with sign-in', () => {
    const allow = vi.fn();
    const grant = {
      allow,
      purpose: (reason: string) => ({ applet: 'database', reason, source: { kind: 'connection', id: 'c' } }),
      end: vi.fn(),
    };
    const entra = entraEgressRules(ENTRA);
    firstHopSockets(
      {} as never,
      grant as never,
      [{ host: 'bastion.example.com', port: 22 }] as never,
      'ssh',
      entra,
    );
    expect(allow).toHaveBeenCalledTimes(1);
    expect(allow.mock.calls[0]?.[0]).toEqual([
      { host: 'bastion.example.com', port: 22, protocol: 'ssh' },
      { host: 'login.microsoftonline.com', port: 443, protocol: 'https' },
    ]);
  });
});
