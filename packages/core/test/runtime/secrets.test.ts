import type { PromptRequest, PromptResponse } from '@suite/contracts';
import { createFakeDriver } from '@suite/driver-api';
import { describe, expect, it } from 'vitest';

import { createDriverRegistry } from '#core/server/drivers';
import { createMemoryStore } from '#core/store/memory';
import { createPromptManager } from '#core/runtime/prompts';
import { createSecretBroker } from '#core/runtime/secrets';
import {
  connectionConfig,
  fakeMain,
  recordingEvents,
  recordingLogger,
  windowA,
  type FakeMainOptions,
} from './fakes';

const PASSWORD = 'hunter2-very-secret';

/** A broker whose prompts are answered by `answer` (null = never answered here). */
function setup(
  options: FakeMainOptions & { answer?: (request: PromptRequest) => PromptResponse | null } = {},
) {
  const store = createMemoryStore();
  const events = recordingEvents();
  const logger = recordingLogger();
  const prompts = createPromptManager({ events });
  const { main, encrypted } = fakeMain(options);
  const drivers = createDriverRegistry([
    createFakeDriver().descriptor,
    {
      ...createFakeDriver({ engine: 'filedb' }).descriptor,
      info: { ...createFakeDriver({ engine: 'filedb' }).descriptor.info, fields: [], urlSchemes: [] },
    },
  ]);
  const requests: PromptRequest[] = [];
  const answer = options.answer;
  events.toOrigin = (origin, event, payload) => {
    if (event !== 'prompt.request') return;
    const request = payload as PromptRequest;
    requests.push(request);
    const response = answer?.(request);
    if (response) queueMicrotask(() => prompts.respond(origin, request.promptId, response));
  };
  const secrets = createSecretBroker({ store, main, prompts, logger, drivers });
  return { store, secrets, requests, logger, encrypted };
}

const typed = (value: string | null, remember = false): PromptResponse => ({
  kind: 'secret',
  value,
  remember,
});

describe('secret broker', () => {
  it('decrypts a stored secret with policy store, without prompting', async () => {
    const { store, secrets, requests } = setup();
    store.connections.save(connectionConfig());
    store.secrets.set('conn-1', 'dbPassword', { ciphertext: `enc:${PASSWORD}`, backend: 'keychain' });
    await expect(secrets.get('conn-1', 'dbPassword', windowA)).resolves.toBe(PASSWORD);
    expect(requests).toEqual([]);
  });

  it('prompts the origin when the policy is ask, even with a stored secret', async () => {
    const { store, secrets, requests } = setup({ answer: () => typed(PASSWORD) });
    store.connections.save(connectionConfig({ secretPolicy: { dbPassword: 'ask' } }));
    store.secrets.set('conn-1', 'dbPassword', { ciphertext: 'enc:old', backend: 'keychain' });
    await expect(secrets.get('conn-1', 'dbPassword', windowA)).resolves.toBe(PASSWORD);
    expect(requests).toEqual([
      expect.objectContaining({
        kind: 'secret',
        connectionId: 'conn-1',
        secret: 'dbPassword',
        label: 'Password for alice@db.internal',
        canRemember: true,
      }),
    ]);
  });

  it('prompts when nothing is stored, or when decryption fails', async () => {
    const nothing = setup({ answer: () => typed(PASSWORD) });
    nothing.store.connections.save(connectionConfig());
    await expect(nothing.secrets.get('conn-1', 'dbPassword', windowA)).resolves.toBe(PASSWORD);
    expect(nothing.requests).toHaveLength(1);

    const broken = setup({ decryptFails: true, answer: () => typed(PASSWORD) });
    broken.store.connections.save(connectionConfig());
    broken.store.secrets.set('conn-1', 'dbPassword', { ciphertext: 'enc:x', backend: 'keychain' });
    await expect(broken.secrets.get('conn-1', 'dbPassword', windowA)).resolves.toBe(PASSWORD);
    expect(broken.requests).toHaveLength(1);
  });

  it('labels SSH secrets by hop', async () => {
    const { store, secrets, requests } = setup({ answer: () => typed('x') });
    store.connections.save(connectionConfig());
    await secrets.get('conn-1', 'sshPassphrase:1', windowA);
    await secrets.get('conn-1', 'sshPassword:0', windowA);
    expect(requests.map((r) => (r.kind === 'secret' ? r.label : null))).toEqual([
      'SSH passphrase for hop 2',
      'SSH password for hop 1',
    ]);
  });

  // WP 5.19 plan §3.6: the one cloud credential a user types, named by what it is for.
  it('labels the cloud secret by the connection’s sign-in: an AWS secret key, or an Entra client secret', async () => {
    const { store, secrets, requests } = setup({ answer: () => typed('x') });
    store.connections.save(connectionConfig());
    store.connections.save(
      connectionConfig({
        id: 'conn-aws',
        tunnel: {
          kind: 'awsSsm',
          accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
          profile: null,
          region: 'eu-west-1',
          target: 'i-0123456789abcdef0',
          remoteHost: 'db.internal',
          remotePort: 5432,
        },
      }),
    );
    store.connections.save(
      connectionConfig({
        id: 'conn-entra',
        auth: { kind: 'azureEntra', tenantId: 'contoso.com', clientId: 'app', method: 'clientSecret' },
      }),
    );
    await secrets.get('conn-1', 'cloudSecret', windowA);
    await secrets.get('conn-aws', 'cloudSecret', windowA);
    await secrets.get('conn-entra', 'cloudSecret', windowA);
    expect(requests.map((r) => (r.kind === 'secret' ? r.label : null))).toEqual([
      'AWS secret access key',
      'AWS secret access key',
      'Entra client secret',
    ]);
  });

  it('rejects PROMPT_CANCELLED when the user cancels the prompt', async () => {
    const { store, secrets } = setup({ answer: () => typed(null) });
    store.connections.save(connectionConfig());
    await expect(secrets.get('conn-1', 'dbPassword', windowA)).rejects.toMatchObject({
      code: 'PROMPT_CANCELLED',
    });
  });

  it('remembers an answer by encrypting and storing it, and switches an ask policy to store', async () => {
    const { store, secrets, encrypted } = setup({ answer: () => typed(PASSWORD, true) });
    store.connections.save(connectionConfig({ secretPolicy: { dbPassword: 'ask' } }));
    await secrets.get('conn-1', 'dbPassword', windowA);
    expect(encrypted).toEqual([PASSWORD]);
    expect(store.secrets.get('conn-1', 'dbPassword')).toEqual({
      ciphertext: `enc:${PASSWORD}`,
      backend: 'keychain',
    });
    expect(store.connections.get('conn-1')?.secretPolicy.dbPassword).toBe('store');
  });

  it('never stores, nor offers to, when secret storage is weak', async () => {
    const weak = { available: true, backend: 'basic_text', weak: true };
    const { store, secrets, encrypted, requests } = setup({
      status: weak,
      answer: () => typed(PASSWORD, true),
    });
    store.connections.save(connectionConfig());
    await expect(secrets.get('conn-1', 'dbPassword', windowA)).resolves.toBe(PASSWORD);
    expect(requests[0]).toMatchObject({ canRemember: false });
    expect(encrypted).toEqual([]);
    expect(store.secrets.get('conn-1', 'dbPassword')).toBeNull();
  });

  it('asks instead of decrypting when storage is weak and the policy is unset', async () => {
    const weak = { available: true, backend: 'basic_text', weak: true };
    const { store, secrets, requests } = setup({ status: weak, answer: () => typed('typed') });
    store.connections.save(connectionConfig());
    store.secrets.set('conn-1', 'dbPassword', { ciphertext: 'enc:stored', backend: 'basic_text' });
    await expect(secrets.get('conn-1', 'dbPassword', windowA)).resolves.toBe('typed');
    expect(requests).toHaveLength(1);
  });

  it('returns null when the engine needs no password: no user, or a driver without a password field', async () => {
    const { store, secrets, requests } = setup();
    store.connections.save(connectionConfig({ user: null }));
    store.connections.save(connectionConfig({ id: 'file', engine: 'filedb' }));
    await expect(secrets.get('conn-1', 'dbPassword', windowA)).resolves.toBeNull();
    await expect(secrets.get('file', 'dbPassword', windowA)).resolves.toBeNull();
    expect(requests).toEqual([]);
  });

  it('answers NOT_FOUND for an unknown connection', async () => {
    const { secrets } = setup();
    await expect(secrets.get('nope', 'dbPassword', windowA)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('passes encrypt and status through to main, with the backend', async () => {
    const { secrets } = setup();
    await expect(secrets.encrypt('pw')).resolves.toEqual({ ciphertext: 'enc:pw', backend: 'keychain' });
    await expect(secrets.status()).resolves.toEqual({ available: true, backend: 'keychain', weak: false });
  });

  it('never logs the plaintext', async () => {
    const { store, secrets, logger } = setup({ decryptFails: true, answer: () => typed(PASSWORD, true) });
    store.connections.save(connectionConfig());
    store.secrets.set('conn-1', 'dbPassword', { ciphertext: `enc:${PASSWORD}`, backend: 'keychain' });
    await secrets.get('conn-1', 'dbPassword', windowA);
    expect(logger.lines.length).toBeGreaterThan(0);
    expect(logger.lines.join('\n')).not.toContain(PASSWORD);
  });
});

// WP 5.20 PR 5 (plan §3.3): sync seals only what is stored under policy `store`, read without ever prompting.
describe('secret broker: peekStored', () => {
  it('reads a stored secret under policy store, and never prompts', async () => {
    const { store, secrets, requests } = setup({ answer: () => typed('typed') });
    store.connections.save(connectionConfig());
    store.secrets.set('conn-1', 'dbPassword', { ciphertext: `enc:${PASSWORD}`, backend: 'keychain' });
    await expect(secrets.peekStored('conn-1', 'dbPassword')).resolves.toBe(PASSWORD);
    await expect(secrets.peekStored('conn-1', 'sshPassword:0')).resolves.toBeNull();
    await expect(secrets.peekStored('nope', 'dbPassword')).resolves.toBeNull();
    expect(requests).toEqual([]);
  });

  it('answers null under policy ask, on a weak keyring by default, and when decrypting fails', async () => {
    const ask = setup();
    ask.store.connections.save(connectionConfig({ secretPolicy: { dbPassword: 'ask' } }));
    ask.store.secrets.set('conn-1', 'dbPassword', { ciphertext: `enc:${PASSWORD}`, backend: 'keychain' });
    await expect(ask.secrets.peekStored('conn-1', 'dbPassword')).resolves.toBeNull();
    const weak = setup({ status: { available: true, backend: 'basic_text', weak: true } });
    weak.store.connections.save(connectionConfig());
    weak.store.secrets.set('conn-1', 'dbPassword', { ciphertext: `enc:${PASSWORD}`, backend: 'basic_text' });
    await expect(weak.secrets.peekStored('conn-1', 'dbPassword')).resolves.toBeNull();
    const broken = setup({ decryptFails: true });
    broken.store.connections.save(connectionConfig());
    broken.store.secrets.set('conn-1', 'dbPassword', { ciphertext: `enc:${PASSWORD}`, backend: 'keychain' });
    await expect(broken.secrets.peekStored('conn-1', 'dbPassword')).resolves.toBeNull();
    expect(JSON.stringify(broken.logger)).not.toContain(PASSWORD);
  });
});

describe('secret broker: Server secrets', () => {
  const draft = {
    name: 'web-1',
    host: 'web-1.example.com',
    port: 22,
    user: 'deploy',
    auth: 'password' as const,
    keyPath: null,
    jumpHosts: [],
    environment: 'production' as const,
    color: null,
    secretPolicy: 'store' as const,
  };

  it('decrypts a stored Server secret without prompting', async () => {
    const { store, secrets, requests } = setup();
    const server = store.servers.insert(draft);
    store.serverSecrets.set(server.id, 'password', { ciphertext: `enc:${PASSWORD}`, backend: 'keychain' });
    await expect(secrets.getForServer(server.id, 'password', windowA)).resolves.toBe(PASSWORD);
    expect(requests).toEqual([]);
  });

  it('asks with the serverId, never a connectionId, and remembers in server_secrets', async () => {
    const { store, secrets, requests, encrypted } = setup({ answer: () => typed(PASSWORD, true) });
    const server = store.servers.insert(draft);
    await expect(secrets.getForServer(server.id, 'hopPassword:0', windowA)).resolves.toBe(PASSWORD);
    expect(requests).toEqual([
      expect.objectContaining({
        kind: 'secret',
        connectionId: null,
        serverId: server.id,
        secret: 'hopPassword:0',
        canRemember: true,
      }),
    ]);
    expect(encrypted).toEqual([PASSWORD]);
    expect(store.serverSecrets.get(server.id, 'hopPassword:0')).toEqual({
      ciphertext: `enc:${PASSWORD}`,
      backend: 'keychain',
    });
  });

  it('always asks with policy ask, even with a stored secret', async () => {
    const { store, secrets, requests } = setup({ answer: () => typed('typed-now') });
    const server = store.servers.insert({ ...draft, secretPolicy: 'ask' });
    store.serverSecrets.set(server.id, 'password', { ciphertext: `enc:${PASSWORD}`, backend: 'keychain' });
    await expect(secrets.getForServer(server.id, 'password', windowA)).resolves.toBe('typed-now');
    expect(requests).toHaveLength(1);
  });

  it('rejects PROMPT_CANCELLED when the prompt is cancelled, and NOT_FOUND for an unknown Server', async () => {
    const { store, secrets } = setup({ answer: () => typed(null) });
    const server = store.servers.insert(draft);
    await expect(secrets.getForServer(server.id, 'password', windowA)).rejects.toMatchObject({
      code: 'PROMPT_CANCELLED',
    });
    await expect(secrets.getForServer('nope', 'password', windowA)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });
});

describe('secret broker: remembering a Server secret under policy ask', () => {
  it('switches the Server to store', async () => {
    const { store, secrets } = setup({ answer: () => typed(PASSWORD, true) });
    const server = store.servers.insert({
      name: 'web-1',
      host: 'web-1.example.com',
      port: 22,
      user: 'deploy',
      auth: 'password',
      keyPath: null,
      jumpHosts: [],
      environment: 'production',
      color: null,
      secretPolicy: 'ask',
    });
    await secrets.getForServer(server.id, 'password', windowA);
    expect(store.servers.get(server.id)).toEqual({ ...server, secretPolicy: 'store' });
  });
});
