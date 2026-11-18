import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { withBrand } from '@suite/brand';
import type { PromptRequest, PromptResponse, ServerDraft } from '@suite/contracts';
import { createEgressGate, memoryLedgerSink } from '@suite/egress';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createSavedPathGrants } from '#core/files/saved-grants';

import { createPromptManager } from '#core/runtime/prompts';
import { createSecretBroker } from '#core/runtime/secrets';
import { createDriverRegistry } from '#core/server/drivers';
import { createServersService } from '#core/servers/service';
import { createMemoryStore } from '#core/store/memory';
import {
  connectionConfig,
  fakeMain,
  fakeSsh,
  recordingEvents,
  recordingLogger,
  windowA,
} from '../runtime/fakes';

// servers.* (suite integration design §3.5, §4.2) with a fake @suite/ssh.

const PASSWORD = 'server-pw-31337';

const draft = (extra: Partial<ServerDraft> = {}): ServerDraft => ({
  name: 'web-1',
  host: 'web-1.example.com',
  port: 22,
  user: 'deploy',
  auth: 'password',
  keyPath: null,
  jumpHosts: [],
  environment: 'production',
  color: null,
  secretPolicy: 'store',
  ...extra,
});

let root: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), 'servers-service-')));
  mkdirSync(path.join(root, 'data'));
  mkdirSync(path.join(root, 'work'));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** A new empty key file in the work folder (which is also the home folder). */
const keyFile = (name: string): string => {
  const file = path.join(root, 'work', name);
  writeFileSync(file, '');
  return file;
};

/** A service whose prompts are answered by `answer`; host keys are accepted once unless `answer` says otherwise. */
function setup(answer: (request: PromptRequest) => PromptResponse | null = () => null) {
  const store = createMemoryStore();
  const events = recordingEvents();
  const logger = recordingLogger();
  const prompts = createPromptManager({ events });
  const { main } = fakeMain();
  const ssh = fakeSsh({ sessionPassword: PASSWORD });
  const requests: PromptRequest[] = [];
  const toOrigin = events.toOrigin.bind(events);
  events.toOrigin = (origin, event, payload) => {
    toOrigin(origin, event, payload);
    if (event !== 'prompt.request') return;
    const request = payload as PromptRequest;
    requests.push(request);
    const response =
      answer(request) ?? (request.kind === 'hostKey' ? { kind: 'hostKey', decision: 'acceptOnce' } : null);
    if (response) queueMicrotask(() => prompts.respond(origin, request.promptId, response));
  };
  const secrets = createSecretBroker({ store, main, prompts, logger, drivers: createDriverRegistry([]) });
  const savedGrants = createSavedPathGrants({
    store,
    paths: {
      dataDir: path.join(root, 'data'),
      tempDir: path.join(root, 'temp'),
      logsDir: path.join(root, 'logs'),
    },
    home: path.join(root, 'work'),
  });
  const service = createServersService({
    store,
    events,
    ssh,
    prompts,
    secrets,
    egress: createEgressGate({ sink: memoryLedgerSink() }),
    savedGrants,
  });
  return { store, events, logger, ssh, requests, service, savedGrants };
}

const typed = (value: string | null, remember = false): PromptResponse => ({
  kind: 'secret',
  value,
  remember,
});

describe('servers CRUD', () => {
  it('creates, lists, gets, updates and removes, broadcasting servers.changed', () => {
    const { service, events } = setup();
    const server = service.create(draft());
    expect(server).toEqual({ ...draft(), id: expect.any(String) as string });
    expect(service.list()).toEqual([server]);
    expect(service.get(server.id)).toEqual(server);
    expect(service.update(server.id, draft({ port: 2222 }))).toEqual({ ...server, port: 2222 });
    service.remove(server.id);
    expect(service.list()).toEqual([]);
    expect(events.of('servers.changed').map((e) => e.payload)).toEqual([
      { serverId: server.id, reason: 'created' },
      { serverId: server.id, reason: 'updated' },
      { serverId: server.id, reason: 'removed' },
    ]);
  });

  it('answers NOT_FOUND for an unknown Server', () => {
    const { service } = setup();
    expect(() => service.get('nope')).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
    expect(() => service.update('nope', draft())).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
    expect(() => service.remove('nope')).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
  });

  it('refuses to remove a Server a Project links to, listing every use', () => {
    const { service, store } = setup();
    const server = service.create(draft());
    const project = store.projects.insert({
      rootPath: '/code/shop',
      data: {
        name: 'shop',
        color: null,
        environments: [],
        detected: {
          laravel: false,
          phpConstraint: null,
          nodeEngines: null,
          gitRemote: null,
          defaultBranch: null,
          envDatabase: null,
        },
        lastGoodFile: null,
      },
    });
    for (const environmentKey of ['staging', 'production'])
      store.projectLinks.add({
        projectId: project.id,
        environmentKey,
        applet: 'shared',
        kind: 'server',
        targetId: server.id,
      });
    let error: unknown;
    try {
      service.remove(server.id);
    } catch (caught) {
      error = caught;
    }
    expect(error).toMatchObject({
      code: 'SERVER_IN_USE',
      data: {
        uses: [
          { kind: 'projectLink', projectId: project.id, projectName: 'shop', environmentKey: 'staging' },
          { kind: 'projectLink', projectId: project.id, projectName: 'shop', environmentKey: 'production' },
        ],
      },
    });
    expect(service.get(server.id)).toEqual(server);
  });

  it('refuses to remove a Server a connection tunnels through, naming the connection (2.56.0)', () => {
    const { service, store } = setup();
    const server = service.create(draft());
    store.connections.save(connectionConfig({ id: 'c1', name: 'Shop', sshServerId: server.id }));
    store.connections.save(connectionConfig({ id: 'c2', name: 'Blog', sshServerId: 'another-server' }));
    store.connections.save(connectionConfig({ id: 'c3', name: 'Local' }));
    expect(() => service.remove(server.id)).toThrow(
      expect.objectContaining({
        code: 'SERVER_IN_USE',
        data: { uses: [{ kind: 'connection', connectionId: 'c1', connectionName: 'Shop' }] },
      }),
    );
    expect(service.get(server.id)).toEqual(server);
    store.connections.save(connectionConfig({ id: 'c1', name: 'Shop', sshServerId: null }));
    service.remove(server.id);
    expect(service.list()).toEqual([]);
  });
});

// ROB-121: a Server signs in with only the keys the user chose for it in one of main's dialogs, jump hosts' too.
describe('servers keys', () => {
  const hint = 'Edit the connection or server and choose the key with Browse…';

  it('servers.test refuses an ungranted keyPath, naming it', async () => {
    const { service, ssh } = setup();
    const key = keyFile('id_unchosen');
    const server = service.create(draft({ auth: 'key', keyPath: key }));
    await expect(service.test(server.id, windowA)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'notChosen' },
      message: withBrand("id_unchosen wasn't chosen in {brand}"),
      hint,
    });
    expect(ssh.sessions).toEqual([]);
  });

  it('a key grant lets it sign in, with the checked real path', async () => {
    const { service, ssh, savedGrants } = setup();
    const key = keyFile('id_chosen');
    await savedGrants.grant('key', [key]);
    const server = service.create(draft({ auth: 'key', keyPath: key }));
    await expect(service.test(server.id, windowA)).resolves.toMatchObject({ ok: true });
    expect(ssh.sessions[0]?.options.hops.map((hop) => hop.keyFiles)).toEqual([[key]]);
  });

  it('refuses an ungranted key when an applet opens a session', async () => {
    const { service } = setup();
    const server = service.create(draft({ auth: 'key', keyPath: keyFile('id_unchosen') }));
    await expect(service.open(server.id, windowA)).rejects.toMatchObject({
      data: { reason: 'notChosen' },
    });
  });

  it('checks jump host keys too', async () => {
    const { service, ssh, savedGrants } = setup();
    const own = keyFile('id_own');
    const jump = keyFile('id_jump');
    await savedGrants.grant('key', [own]);
    const server = service.create(
      draft({
        auth: 'key',
        keyPath: own,
        jumpHosts: [{ alias: null, host: 'bastion', port: 22, user: 'jump', auth: 'key', keyFile: jump }],
      }),
    );
    await expect(service.test(server.id, windowA)).rejects.toMatchObject({
      message: withBrand("id_jump wasn't chosen in {brand}"),
    });
    await savedGrants.grant('key', [jump]);
    await expect(service.test(server.id, windowA)).resolves.toMatchObject({ ok: true, hops: 2 });
    expect(ssh.sessions[0]?.options.hops.map((hop) => hop.keyFiles)).toEqual([[jump], [own]]);
  });

  it('ignores a leftover key the sign-in does not read', async () => {
    const { service } = setup();
    const server = service.create(draft({ auth: 'agent', keyPath: keyFile('id_leftover') }));
    await expect(service.test(server.id, windowA)).resolves.toMatchObject({ ok: true });
  });
});

describe('servers.test', () => {
  it('connects through the jump hosts to the Server and runs true', async () => {
    const { service, ssh, store } = setup();
    const server = service.create(
      draft({
        auth: 'agent',
        jumpHosts: [
          {
            alias: null,
            host: 'bastion.example.com',
            port: 2200,
            user: 'jump',
            auth: 'agent',
            keyFile: null,
          },
        ],
      }),
    );
    const result = await service.test(server.id, windowA);
    expect(result).toEqual({ ok: true, roundTripMs: expect.any(Number) as number, hops: 2 });
    const [session] = ssh.sessions;
    expect(session?.options.hops.map((h) => [h.host, h.port, h.user])).toEqual([
      ['bastion.example.com', 2200, 'jump'],
      ['web-1.example.com', 22, 'deploy'],
    ]);
    expect(session?.commands).toEqual(['true']);
    expect(session?.closed).toBe(true);
    expect(store.knownHosts.list()).toEqual([]);
  });

  it('rejects SSH_AUTH_FAILED for a wrong password, without the secret anywhere', async () => {
    const wrong = 'wrong-password-8472';
    const { service, logger, requests } = setup((request) =>
      request.kind === 'secret' ? typed(wrong) : null,
    );
    const server = service.create(draft({ secretPolicy: 'ask' }));
    const error = await service.test(server.id, windowA).then(
      () => null,
      (caught: unknown) => caught,
    );
    expect(error).toMatchObject({ code: 'SSH_AUTH_FAILED' });
    expect(JSON.stringify(error)).not.toContain(wrong);
    expect((error as Error).message).not.toContain(wrong);
    expect(logger.lines.join('\n')).not.toContain(wrong);
    const secretPrompt = requests.find((r) => r.kind === 'secret');
    expect(secretPrompt).toMatchObject({ serverId: server.id, connectionId: null, secret: 'password' });
  });

  it('asks for a jump host password with its hop key, and remembers it in server_secrets', async () => {
    const { service, store, requests } = setup((request) =>
      request.kind === 'secret' ? typed(PASSWORD, true) : null,
    );
    const server = service.create(
      draft({
        auth: 'agent',
        jumpHosts: [
          { alias: null, host: 'bastion', port: 22, user: 'jump', auth: 'password', keyFile: null },
        ],
      }),
    );
    await expect(service.test(server.id, windowA)).resolves.toMatchObject({ ok: true });
    expect(requests.filter((r) => r.kind === 'secret')).toEqual([
      expect.objectContaining({ serverId: server.id, secret: 'hopPassword:0' }),
    ]);
    expect(store.serverSecrets.get(server.id, 'hopPassword:0')).toEqual({
      ciphertext: `enc:${PASSWORD}`,
      backend: 'keychain',
    });
    await expect(service.test(server.id, windowA)).resolves.toMatchObject({ ok: true });
    expect(requests.filter((r) => r.kind === 'secret')).toHaveLength(1);
  });

  it('reports a rejected host key as the verifier does', async () => {
    const { service } = setup((request) =>
      request.kind === 'hostKey' ? { kind: 'hostKey', decision: 'reject' } : null,
    );
    const server = service.create(draft({ auth: 'agent' }));
    await expect(service.test(server.id, windowA)).rejects.toMatchObject({ code: 'SSH_HOST_KEY_UNKNOWN' });
  });

  // Deploy Phase 3 plan §2 choice 7: the sshd guard proves the deploy user's login on the same record.
  it('opens the same record as another user with keys only, never offering a stored password', async () => {
    const { service, ssh, store, requests } = setup((request) =>
      request.kind === 'secret' ? typed(PASSWORD, true) : null,
    );
    const hop = {
      alias: null,
      host: 'bastion',
      port: 22,
      user: 'jump',
      auth: 'agent' as const,
      keyFile: null,
    };
    const server = service.create(draft({ auth: 'auto', user: 'root', jumpHosts: [hop] }));
    store.serverSecrets.set(server.id, 'password', { ciphertext: `enc:${PASSWORD}`, backend: 'keychain' });
    const session = await service.open(server.id, windowA, undefined, 'deploy', {
      user: 'deploy',
      keysOnly: true,
    });
    await session.close();
    const options = ssh.sessions[0]!.options;
    expect(options.hops.map((h) => h.user)).toEqual(['jump', 'deploy']);
    // Only the last hop is keys-only: agent and keys, never an empty keyboard-interactive try (review of #320).
    expect(options.hops.map((h) => h.keysOnly === true)).toEqual([false, true]);
    expect(await options.getSecret(1, 'password')).toBeNull(); // the target hop's password is never offered
    expect(await options.keyboardInteractive(1, { name: '', instructions: '', prompts: [] })).toBeNull();
    expect(requests.filter((r) => r.kind === 'secret' || r.kind === 'keyboardInteractive')).toEqual([]);
    // A record that only logs in with a password can't prove a key login.
    const password = service.create(draft({ name: 'web-2', auth: 'password' }));
    await expect(
      service.open(password.id, windowA, undefined, 'deploy', { user: 'deploy', keysOnly: true }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  // 2.69.0 (brief 2026-11-14, B3): push-to-deploy writes a jump host login's line in that login's own session.
  it('opens a session that ends at one of the jump hosts, signing in there with that hop’s own secrets', async () => {
    const { service, ssh, store } = setup();
    const hop = (host: string, user: string, auth: 'agent' | 'password') => ({
      alias: null,
      host,
      port: 22,
      user,
      auth,
      keyFile: null,
    });
    const jumpHosts = [hop('edge', 'a', 'agent'), hop('inner', 'b', 'password')];
    const server = service.create(draft({ auth: 'agent', jumpHosts }));
    store.serverSecrets.set(server.id, 'hopPassword:1', {
      ciphertext: `enc:${PASSWORD}`,
      backend: 'keychain',
    });
    const session = await service.openHop(server.id, 1, windowA);
    await session.close();
    const options = ssh.sessions[0]!.options;
    expect(options.hops.map((h) => [h.host, h.user])).toEqual([
      ['edge', 'a'],
      ['inner', 'b'],
    ]);
    expect(await options.getSecret(1, 'password')).toBe(PASSWORD);
    await expect(service.openHop(server.id, 2, windowA)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  it('opens a session for applets that the caller closes', async () => {
    const { service, ssh } = setup();
    const server = service.create(draft({ auth: 'agent' }));
    const session = await service.open(server.id, windowA);
    await session.exec('uname');
    expect(ssh.sessions[0]?.commands).toEqual(['uname']);
    expect(ssh.sessions[0]?.closed).toBe(false);
    await session.close();
  });
});
