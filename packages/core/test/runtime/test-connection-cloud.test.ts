import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { AuthConfig, ConnectionConfig, TunnelConfig } from '@suite/contracts';
import { createFakeDriver } from '@suite/driver-api';
import { createCoreClient, createMemoryPair } from '@suite/rpc';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createMemoryStore, silentLogger, startCore, type CoreHandle } from '#core/index';
import { connectionConfig, fakeMain } from './fakes';

// WP 5.19 §3.8: `connections.test` through a cloud tunnel and with cloud sign-in, over the cloud tool fakes. The steps
// run preConnect, tunnel, tcp, tls, token, auth, ready; a failure marks its step and skips the rest; nothing stays
// running afterwards.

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
  profile: 'dev',
  region: 'eu-west-1',
};
const RDS: AuthConfig = { kind: 'awsRdsIam', accessKeyId: null, profile: null, region: 'eu-west-1' };

let temp = '';
const handles: CoreHandle[] = [];
beforeEach(() => {
  temp = mkdtempSync(path.join(tmpdir(), 'suite-cloud-test-'));
  vi.stubEnv('FAKE_CLOUD_TOKEN', TOKEN);
  vi.stubEnv('FAKE_CLOUD_UPSTREAM', '9');
});
afterEach(() => {
  for (const handle of handles.splice(0)) handle.close();
  vi.unstubAllEnvs();
  rmSync(temp, { recursive: true, force: true });
});

function start() {
  const fake = createFakeDriver({ engine: 'postgres', password: TOKEN });
  const store = createMemoryStore();
  store.settings.set('connections.awsCliPath', path.join(BIN, 'aws'));
  store.settings.set('connections.ssmPluginPath', path.join(BIN, 'session-manager-plugin'));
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
  return { client: createCoreClient(client, { windowId: 'w1', validateResults: true }), store };
}

const draft = (overrides: Partial<ConnectionConfig>) => {
  const {
    id: _id,
    order: _o,
    createdAt: _c,
    updatedAt: _u,
    lastUsedAt: _l,
    ...rest
  } = connectionConfig({
    engine: 'postgres',
    ssl: VERIFIED,
    ...overrides,
  });
  void [_id, _o, _c, _u, _l];
  return rest;
};
const shape = (steps: { step: string; status: string }[]) => steps.map((s) => `${s.step}:${s.status}`);

describe.skipIf(!posix)('connections.test through the cloud', () => {
  it('runs tunnel, tcp, tls, token, auth and ready in order, naming the tunnel and the token’s expiry', async () => {
    const { client, store } = start();
    const result = await client.connections.test({ draft: draft({ tunnel: SSM, auth: RDS }) });
    expect(shape(result.steps)).toEqual(['tunnel:ok', 'tcp:ok', 'tls:ok', 'token:ok', 'auth:ok', 'ready:ok']);
    expect(result.steps[0]?.message).toMatch(
      /^AWS SSM through i-0123456789abcdef0 to db\.internal:5432, on local port \d+/,
    );
    // The fixed token's X-Amz-Date is far ahead, so the provider takes 15 minutes from now.
    expect(result.steps[3]?.message).toMatch(/^AWS IAM token for alice, valid until \d\d:\d\d UTC$/);
    await vi.waitFor(() => expect(store.trackedProcesses.list()).toEqual([]), { timeout: 5_000 });
  });

  it('fails the tunnel step with the sign-in hint when the SSO session expired, and skips the rest', async () => {
    vi.stubEnv('FAKE_CLOUD_FAIL', 'signInExpired');
    vi.stubEnv('FAKE_CLOUD_FAIL_ON', 'start-session');
    const { client, store } = start();
    const result = await client.connections.test({ draft: draft({ tunnel: SSM, auth: RDS }) });
    expect(shape(result.steps)).toEqual([
      'tunnel:error',
      'tcp:skipped',
      'tls:skipped',
      'token:skipped',
      'auth:skipped',
      'ready:skipped',
    ]);
    expect(result.steps[0]?.error).toMatchObject({
      code: 'TOOL_FAILED',
      hint: expect.stringContaining('aws sso login --profile dev') as string,
    });
    await vi.waitFor(() => expect(store.trackedProcesses.list()).toEqual([]), { timeout: 5_000 });
  });

  it('fails the token step on a sign-in failure, with tcp and tls skipped before it', async () => {
    vi.stubEnv('FAKE_CLOUD_FAIL', 'noCredentials');
    vi.stubEnv('FAKE_CLOUD_FAIL_ON', 'generate-db-auth-token');
    const { client } = start();
    const result = await client.connections.test({ draft: draft({ auth: RDS }) });
    expect(shape(result.steps)).toEqual([
      'tcp:skipped',
      'tls:skipped',
      'token:error',
      'auth:skipped',
      'ready:skipped',
    ]);
    expect(result.steps[2]?.error).toMatchObject({ code: 'TOOL_FAILED', data: { reason: 'noCredentials' } });
  });
});
