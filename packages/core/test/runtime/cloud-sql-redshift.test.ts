import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { AuthConfig, ConnectionConfig, ConnectionState } from '@suite/contracts';
import { createFakeDriver } from '@suite/driver-api';
import { createCoreClient, createMemoryPair } from '@suite/rpc';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createMemoryStore, silentLogger, startCore, type CoreHandle } from '#core/index';
import { runtimeInternals } from '#core/runtime/internals';
import { connectionConfig, fakeMain } from './fakes';

// B10 (2.75.0): opening and testing a connection that signs in to Google Cloud SQL through the user's Cloud SQL Auth
// Proxy, and to Amazon Redshift with the user's AWS CLI, over the cloud tool fakes and a fake driver. Cloud SQL's proxy
// is the connection's cloud tunnel and signs in itself: the driver gets no password at all, never the stored one. Redshift
// mints a password for the user it names, which replaces the connection's.

const posix = process.platform !== 'win32';
const BIN = path.join(import.meta.dirname, '..', 'tunnels', 'fixtures', 'bin');
const PLAIN = { mode: 'disable', caFile: null, certFile: null, keyFile: null } as const;
const VERIFIED = { ...PLAIN, mode: 'verify-full' } as const;
const GCP: AuthConfig = {
  kind: 'gcpCloudSqlIam',
  instance: 'shop-prod:europe-west4:shop-db',
  ipType: 'private',
};
const REDSHIFT: AuthConfig = {
  kind: 'awsRedshiftIam',
  target: { kind: 'cluster', clusterId: 'analytics' },
  accessKeyId: null,
  profile: null,
  region: 'eu-west-1',
};

let temp = '';
const handles: CoreHandle[] = [];
beforeEach(() => {
  temp = mkdtempSync(path.join(tmpdir(), 'suite-cloud-sql-redshift-'));
  vi.stubEnv('FAKE_CLOUD_LOG', path.join(temp, 'runs.jsonl'));
  vi.stubEnv('FAKE_CLOUD_UPSTREAM', '9');
});
afterEach(() => {
  for (const handle of handles.splice(0)) handle.close();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(temp, { recursive: true, force: true });
});

/** The fakes' runs: each tool and its argv. */
const runs = (): { tool: string; argv: string[] }[] => {
  try {
    return readFileSync(path.join(temp, 'runs.jsonl'), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { tool: string; argv: string[] });
  } catch {
    return [];
  }
};

function start(config: Partial<ConnectionConfig>) {
  const engine = config.engine ?? 'postgres';
  const fake = createFakeDriver({ engine, password: null, databases: ['postgres', 'dev'] });
  const connect = vi.spyOn(fake.descriptor, 'connect');
  const store = createMemoryStore();
  store.connections.save(connectionConfig({ user: 'ada@example.com', ...config, engine }));
  store.secrets.set('conn-1', 'dbPassword', { ciphertext: 'enc:stored-password', backend: 'keychain' });
  store.settings.set('connections.awsCliPath', path.join(BIN, 'aws'));
  store.settings.set('connections.cloudSqlProxyPath', path.join(BIN, 'cloud-sql-proxy'));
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
  const states: ConnectionState[] = [];
  const rpc = createCoreClient(client, { windowId: 'w1', validateResults: true });
  rpc.on('connection.state', (event) => void states.push(event.state));
  return { client: rpc, connect, states, internals: runtimeInternals(core.services) };
}

const draftOf = (config: ReturnType<typeof connectionConfig>) => {
  const { id: _id, order: _order, createdAt: _c, updatedAt: _u, lastUsedAt: _l, ...draft } = config;
  void [_id, _order, _c, _u, _l];
  return draft;
};

describe.skipIf(!posix)('Cloud SQL and Redshift IAM sign-in', () => {
  it('opens Cloud SQL through its proxy, with no password at all and no token', async () => {
    const { client, connect, states, internals } = start({ auth: GCP, ssl: PLAIN });
    await client.connections.open({ id: 'conn-1' });
    expect(states).toEqual(expect.arrayContaining(['tunnelConnecting', 'connecting', 'ready']));
    expect(states).not.toContain('signingIn');
    const runtime = internals.connections.ready('conn-1');
    const params = connect.mock.calls[0]?.[0];
    expect(params).toMatchObject({
      host: '127.0.0.1',
      port: runtime.tunnel?.localPort,
      user: 'ada@example.com',
      password: null,
    });
    expect(params).not.toHaveProperty('cloudToken');
    expect(runtime.tokens).toBeNull();
    const proxy = runs().filter((run) => run.tool === 'cloudSqlProxy' && !run.argv.includes('--version'));
    expect(proxy).toHaveLength(1);
    expect(proxy[0]?.argv).toEqual(
      expect.arrayContaining(['--auto-iam-authn', '--private-ip', GCP.instance]),
    );
  });

  it('tests Cloud SQL through its proxy: a tunnel step and no token step', async () => {
    const { client, connect } = start({ auth: GCP, ssl: PLAIN });
    const result = await client.connections.test({
      draft: draftOf(
        connectionConfig({ engine: 'postgres', auth: GCP, ssl: PLAIN, user: 'ada@example.com' }),
      ),
    });
    expect(result.ok).toBe(true);
    expect(result.steps.map((step) => step.step)).toContain('tunnel');
    expect(result.steps.map((step) => step.step)).not.toContain('token');
    expect(connect.mock.calls[0]?.[0]).toMatchObject({ password: null });
  });

  it('signs in to Redshift as the user it names, with its temporary password as a cloud token', async () => {
    const { client, connect, states } = start({
      engine: 'redshift',
      auth: REDSHIFT,
      ssl: VERIFIED,
      database: 'dev',
    });
    await client.connections.open({ id: 'conn-1' });
    expect(states).toEqual(expect.arrayContaining(['signingIn', 'connecting', 'ready']));
    const params = connect.mock.calls[0]?.[0];
    expect(params).toMatchObject({ user: 'IAM:ada', cloudToken: 'awsRdsIam' });
    expect(params?.password).toMatch(/^[A-Za-z0-9+/=]{20,}$/);
    expect(params?.password).not.toBe('stored-password');
    const minted = runs().filter((run) => run.argv.includes('get-cluster-credentials-with-iam'));
    expect(minted).toHaveLength(1);
    expect(minted[0]?.argv).toContain('--db-name=dev');
  });

  it('names Redshift’s user in the test’s token step', async () => {
    const { client } = start({ engine: 'redshift', auth: REDSHIFT, ssl: VERIFIED });
    const result = await client.connections.test({
      draft: draftOf(connectionConfig({ engine: 'redshift', auth: REDSHIFT, ssl: VERIFIED })),
    });
    expect(result.steps.find((step) => step.step === 'token')).toMatchObject({
      status: 'ok',
      message: expect.stringMatching(
        /^Redshift credentials for IAM:ada, valid until \d\d:\d\d UTC$/,
      ) as string,
    });
  });
});
