import { createHmac } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';

import type { PromptRequest, PromptResponse, ServerDraft } from '@suite/contracts';
import { createEgressGate, memoryLedgerSink } from '@suite/egress';
import { afterEach, describe, expect, it } from 'vitest';

import { savedGrantsOf } from '#core/files';
import { createPromptManager } from '#core/runtime/prompts';
import { createSecretBroker } from '#core/runtime/secrets';
import { defaultSshApi } from '#core/runtime/ssh-api';
import { createDriverRegistry } from '#core/server/drivers';
import { createServersService } from '#core/servers/service';
import { createMemoryStore } from '#core/store/memory';
import { fakeMain, recordingEvents, recordingLogger, windowA } from '../runtime/fakes';
import { credential } from './live';

// servers.test against the Docker SSH bastions (test/env): bastion-a on 127.0.0.1:22022, bastion-b behind it. A
// changed host key is simulated by changing the saved one, so the shared bastions are never restarted under other
// test runs.

const GENERATED_DIR = process.env['SUITE_TEST_ENV_HOME']?.trim() || path.join(homedir(), '.suite-test-env');
const keyPath = (name: string) => path.join(GENERATED_DIR, 'ssh', name);
const SSH_USER = credential('SUITE_SSH_USER');
const SSH_PASSWORD = credential('SUITE_SSH_PASSWORD');

const appDirs: string[] = [];
afterEach(() => {
  for (const dir of appDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** RFC 6238 TOTP (SHA-1, 6 digits, 30 s), as the bastion's pam_google_authenticator checks it. */
function totp(secretBase32: string, now = Date.now()): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const char of secretBase32.replace(/=+$/, '').toUpperCase())
    bits += alphabet.indexOf(char).toString(2).padStart(5, '0');
  const key = Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(now / 1000 / 30)));
  const digest = createHmac('sha1', key).update(counter).digest();
  const offset = (digest[digest.length - 1] ?? 0) & 0x0f;
  return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

/** Answers prompts like a person would: saves host keys, types the test secrets and suite2fa's code. */
function answer(request: PromptRequest, overrides: { password?: string }): PromptResponse | null {
  switch (request.kind) {
    case 'hostKey':
      return { kind: 'hostKey', decision: 'acceptAndSave' };
    case 'secret':
      return {
        kind: 'secret',
        value:
          request.secret === 'passphrase'
            ? credential('SUITE_KEY_PASSPHRASE')
            : (overrides.password ?? SSH_PASSWORD),
        remember: false,
      };
    case 'keyboardInteractive':
      return {
        kind: 'keyboardInteractive',
        answers: request.prompts.map(({ prompt }) =>
          /code/i.test(prompt) ? totp(credential('SUITE_TOTP_SECRET')) : credential('SUITE_2FA_PASSWORD'),
        ),
      };
    default:
      return null;
  }
}

async function setup(overrides: { password?: string } = {}) {
  const store = createMemoryStore();
  const events = recordingEvents();
  const logger = recordingLogger();
  const prompts = createPromptManager({ events });
  const requests: PromptRequest[] = [];
  events.toOrigin = (origin, event, payload) => {
    if (event !== 'prompt.request') return;
    const request = payload as PromptRequest;
    requests.push(request);
    const response = answer(request, overrides);
    if (response) queueMicrotask(() => prompts.respond(origin, request.promptId, response));
  };
  const secrets = createSecretBroker({
    store,
    main: fakeMain().main,
    prompts,
    logger,
    drivers: createDriverRegistry([]),
  });
  // The app's own folders are its own temp folder: the keys stay in the test environment's folder, as a user's stay in
  // ~/.ssh, since a key inside the app's folders is refused (ROB-121).
  const appDir = mkdtempSync(path.join(tmpdir(), 'suite-servers-'));
  appDirs.push(appDir);
  const savedGrants = savedGrantsOf({
    store,
    paths: { dataDir: appDir, tempDir: path.join(appDir, 'tmp'), logsDir: path.join(appDir, 'logs') },
    logger,
  });
  // The keys the user would have chosen in a dialog.
  await savedGrants.grant('key', [keyPath('id_ed25519'), keyPath('id_ed25519_encrypted')]);
  const service = createServersService({
    store,
    events,
    ssh: defaultSshApi,
    prompts,
    secrets,
    egress: createEgressGate({ sink: memoryLedgerSink() }),
    savedGrants,
  });
  return { store, service, requests, logger, savedGrants };
}

const bastionA = (extra: Partial<ServerDraft> = {}): ServerDraft => ({
  name: 'bastion-a',
  host: '127.0.0.1',
  port: 22022,
  user: SSH_USER,
  auth: 'key',
  keyPath: keyPath('id_ed25519'),
  jumpHosts: [],
  environment: 'staging',
  color: null,
  secretPolicy: 'ask',
  ...extra,
});

describe('servers.test against the bastions', () => {
  it('tests a Server with key authentication', async () => {
    const { service } = await setup();
    const server = service.create(bastionA());
    await expect(service.test(server.id, windowA)).resolves.toEqual({
      ok: true,
      roundTripMs: expect.any(Number) as number,
      hops: 1,
    });
  });

  it('tests a Server with password authentication, asking with the serverId', async () => {
    const { service, requests } = await setup();
    const server = service.create(bastionA({ auth: 'password', keyPath: null }));
    await expect(service.test(server.id, windowA)).resolves.toMatchObject({ ok: true });
    expect(requests.find((r) => r.kind === 'secret')).toMatchObject({
      serverId: server.id,
      connectionId: null,
      secret: 'password',
    });
  });

  it('rejects a wrong password with SSH_AUTH_FAILED and no secret in the error or logs', async () => {
    const wrong = 'not-the-password-90210';
    const { service, logger } = await setup({ password: wrong });
    const server = service.create(bastionA({ auth: 'password', keyPath: null }));
    const error = await service.test(server.id, windowA).then(
      () => null,
      (caught: unknown) => caught,
    );
    expect(error).toMatchObject({ code: 'SSH_AUTH_FAILED' });
    expect(JSON.stringify(error)).not.toContain(wrong);
    expect(String((error as Error).message)).not.toContain(wrong);
    expect(logger.lines.join('\n')).not.toContain(wrong);
  });

  it('tests a Server with an encrypted key, asking for its passphrase', async () => {
    const { service, requests } = await setup();
    const server = service.create(bastionA({ keyPath: keyPath('id_ed25519_encrypted') }));
    await expect(service.test(server.id, windowA)).resolves.toMatchObject({ ok: true });
    expect(requests.find((r) => r.kind === 'secret')).toMatchObject({
      serverId: server.id,
      secret: 'passphrase',
    });
  });

  it('tests bastion-b through bastion-a as a jump host', async () => {
    const { service } = await setup();
    const server = service.create(
      bastionA({
        name: 'bastion-b',
        host: 'bastion-b',
        port: 22,
        jumpHosts: [
          {
            alias: null,
            host: '127.0.0.1',
            port: 22022,
            user: SSH_USER,
            auth: 'key',
            keyFile: keyPath('id_ed25519'),
          },
        ],
      }),
    );
    await expect(service.test(server.id, windowA)).resolves.toMatchObject({ ok: true, hops: 2 });
  });

  it('tests a Server with keyboard-interactive two-factor login', async () => {
    const { service, requests } = await setup();
    const server = service.create(
      bastionA({ user: credential('SUITE_2FA_USER'), auth: 'keyboardInteractive', keyPath: null }),
    );
    await expect(service.test(server.id, windowA)).resolves.toMatchObject({ ok: true });
    expect(requests.some((r) => r.kind === 'keyboardInteractive')).toBe(true);
  });

  it('refuses a changed host key with SSH_HOST_KEY_MISMATCH', async () => {
    const { service, store } = await setup();
    const server = service.create(bastionA());
    await service.test(server.id, windowA);
    const [saved] = store.knownHosts.find('127.0.0.1', 22022);
    expect(saved).toBeDefined();
    if (saved === undefined) return;
    store.knownHosts.remove(saved.id);
    store.knownHosts.add({ ...saved, fingerprintSha256: 'SHA256:somebody-else' });
    await expect(service.test(server.id, windowA)).rejects.toMatchObject({ code: 'SSH_HOST_KEY_MISMATCH' });
  });
});
