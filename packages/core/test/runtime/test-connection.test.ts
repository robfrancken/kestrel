import type { ConnectionConfig, ConnectionDraft, SuiteError } from '@suite/contracts';
import { createFakeDriver } from '@suite/driver-api';
import { createEgressGate, memoryLedgerSink } from '@suite/egress';
import { describe, expect, it } from 'vitest';

import { createPromptManager } from '../../src/runtime/prompts';
import { createSecretBroker } from '../../src/runtime/secrets';
import { createConnectionTester } from '../../src/runtime/test-connection';
import { createDriverRegistry } from '../../src/server/drivers';
import { createMemoryStore } from '../../src/store/memory';
import { connectionConfig, fakeMain, fakeSsh, recordingEvents, recordingLogger, windowA } from './fakes';

const PASSWORD = 'draft-secret-71';
const hop = (host: string) => ({
  alias: null,
  host,
  port: 22,
  user: 'me',
  auth: 'agent' as const,
  keyFile: null,
});

function draftOf(overrides: Partial<ConnectionDraft> = {}): ConnectionDraft {
  const rest: Partial<ConnectionConfig> = connectionConfig();
  for (const key of ['id', 'order', 'createdAt', 'updatedAt', 'lastUsedAt'] as const) delete rest[key];
  return { ...(rest as ConnectionDraft), secrets: { dbPassword: PASSWORD }, ...overrides };
}

function setup(options: { failWith?: SuiteError; tunnelFail?: SuiteError } = {}) {
  const fake = createFakeDriver({ password: PASSWORD });
  if (options.failWith) fake.server.failures.connect = options.failWith;
  const store = createMemoryStore();
  for (const host of ['jump', 'inner'])
    store.knownHosts.add({
      host,
      port: 22,
      keyType: 'ssh-ed25519',
      fingerprintSha256: `SHA256:KEY${host === 'jump' ? 0 : 1}`,
    });
  const events = recordingEvents();
  const logger = recordingLogger();
  const prompts = createPromptManager({ events });
  const drivers = createDriverRegistry([fake.descriptor]);
  const secrets = createSecretBroker({ store, main: fakeMain().main, prompts, logger, drivers });
  const ssh = fakeSsh({ failWith: options.tunnelFail ?? null });
  const tester = createConnectionTester({
    store,
    secrets,
    drivers,
    prompts,
    ssh,
    egress: createEgressGate({ sink: memoryLedgerSink() }),
    applicationName: 'App',
  });
  return { fake, store, ssh, tester };
}

const shape = (steps: { step: string; status: string; hop?: number }[]) =>
  steps.map((s) => `${s.step}${s.hop === undefined ? '' : s.hop}:${s.status}`);

describe('connections.test', () => {
  it('reports every step on success, with the server version, and cleans up', async () => {
    const { tester, fake, store } = setup();
    const result = await tester.test(draftOf(), windowA);
    expect(result).toMatchObject({ ok: true, serverVersion: 'Fake 1.0' });
    expect(shape(result.steps)).toEqual(['tcp:ok', 'tls:skipped', 'auth:ok', 'ready:ok']);
    expect(fake.server.openSessions()).toBe(0);
    expect(store.secrets.keys('conn-1')).toEqual([]);
  });

  it('reports hops with their durations, and tls when SSL is on', async () => {
    const { tester, ssh } = setup();
    const result = await tester.test(
      draftOf({
        ssh: { hops: [hop('jump'), hop('inner')] },
        ssl: { mode: 'require', caFile: null, certFile: null, keyFile: null },
      }),
      windowA,
    );
    expect(shape(result.steps)).toEqual([
      'sshHop0:ok',
      'sshHop1:ok',
      'tcp:ok',
      'tls:ok',
      'auth:ok',
      'ready:ok',
    ]);
    expect(result.steps[0]?.durationMs).toBe(5);
    expect(ssh.tunnels[0]?.closed).toBe(true);
  });

  it.each([
    ['CONNECTION_REFUSED', ['tcp:error', 'tls:skipped', 'auth:skipped', 'ready:skipped']],
    ['CONNECTION_TIMEOUT', ['tcp:error', 'tls:skipped', 'auth:skipped', 'ready:skipped']],
    ['TLS_ERROR', ['tcp:ok', 'tls:error', 'auth:skipped', 'ready:skipped']],
    ['AUTH_FAILED', ['tcp:ok', 'tls:ok', 'auth:error', 'ready:skipped']],
    ['DATABASE_NOT_FOUND', ['tcp:ok', 'tls:ok', 'auth:ok', 'ready:error']],
  ] as const)('maps %s to its step and skips the rest', async (code, expected) => {
    const failure = { code, message: 'nope', retryable: false };
    const { tester } = setup({ failWith: failure });
    const result = await tester.test(
      draftOf({ ssl: { mode: 'require', caFile: null, certFile: null, keyFile: null } }),
      windowA,
    );
    expect(result.ok).toBe(false);
    expect(shape(result.steps)).toEqual(expected);
    expect(result.steps.find((s) => s.status === 'error')).toMatchObject({
      error: { code },
      message: 'nope',
    });
  });

  it('maps an SSH failure to its hop, skips the rest and closes nothing left open', async () => {
    const tunnelFail = {
      code: 'SSH_TUNNEL_FAILED' as const,
      message: 'forward refused',
      retryable: false,
      data: { hop: 1 },
    };
    const { tester, fake } = setup({ tunnelFail });
    const result = await tester.test(draftOf({ ssh: { hops: [hop('jump'), hop('inner')] } }), windowA);
    expect(shape(result.steps)).toEqual([
      'sshHop0:ok',
      'sshHop1:error',
      'tcp:skipped',
      'tls:skipped',
      'auth:skipped',
      'ready:skipped',
    ]);
    expect(fake.server.openSessions()).toBe(0);
  });

  it('uses the stored password of a saved connection when the draft has none', async () => {
    const { tester, store } = setup();
    store.connections.save(connectionConfig());
    store.secrets.set('conn-1', 'dbPassword', { ciphertext: `enc:${PASSWORD}`, backend: 'keychain' });
    const result = await tester.test(draftOf({ id: 'conn-1', secrets: {} }), windowA);
    expect(result.ok).toBe(true);
  });
});
