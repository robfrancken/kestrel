import type { PromptRequest, PromptResponse, ServerDraft } from '@suite/contracts';
import { createEgressGate, memoryLedgerSink } from '@suite/egress';
import { describe, expect, it } from 'vitest';

import { createPromptManager } from '../../src/runtime/prompts';
import { createSecretBroker } from '../../src/runtime/secrets';
import { createDriverRegistry } from '../../src/server/drivers';
import { createServersService } from '../../src/servers/service';
import { createMemoryStore } from '../../src/store/memory';
import { fakeMain, fakeSsh, recordingEvents, recordingLogger, windowA } from '../runtime/fakes';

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
  const service = createServersService({
    store,
    events,
    ssh,
    prompts,
    secrets,
    egress: createEgressGate({ sink: memoryLedgerSink() }),
  });
  return { store, events, logger, ssh, requests, service };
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
