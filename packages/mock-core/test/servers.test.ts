import type { ServerDraft } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { PROJECT_IDS, SAVED_SERVER_IDS } from '../src/testing';
import { ids, memoryStorage, record, setup } from './helpers';

// servers.* in the mock core (suite integration design §4.2, §4.6).

const draft: ServerDraft = {
  name: 'web',
  host: 'web.example.com',
  port: 22,
  user: 'deploy',
  auth: 'agent',
  keyPath: null,
  jumpHosts: [],
  environment: 'staging',
  color: null,
  secretPolicy: 'store',
};

describe('servers.*', () => {
  it('creates, lists, updates and removes Servers, announcing each change', async () => {
    const { core, close } = setup();
    const events = record(core, ['servers.changed']);
    const web = await core.servers.create({ draft });
    expect(web).toEqual({ ...draft, id: expect.any(String) as string });
    const api = await core.servers.create({ draft: { ...draft, name: 'api' } });
    expect((await core.servers.list()).map((s) => s.name)).toEqual(['api', 'web']);
    const updated = await core.servers.update({ id: web.id, draft: { ...draft, port: 2222 } });
    expect(updated).toMatchObject({ id: web.id, port: 2222 });
    expect(await core.servers.get({ id: web.id })).toEqual(updated);
    await core.servers.remove({ id: api.id });
    expect(events.map((e) => e.payload)).toEqual([
      { serverId: web.id, reason: 'created' },
      { serverId: api.id, reason: 'created' },
      { serverId: web.id, reason: 'updated' },
      { serverId: api.id, reason: 'removed' },
    ]);
    close();
  });

  it('answers NOT_FOUND for an unknown Server', async () => {
    const { core, close } = setup();
    await expect(core.servers.get({ id: 'nope' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(core.servers.update({ id: 'nope', draft })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(core.servers.remove({ id: 'nope' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(core.servers.test({ id: 'nope' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    close();
  });

  it('refuses to remove a Server a Project links to, listing the uses', async () => {
    const { core, close } = setup({ scenario: 'projects' });
    await expect(core.servers.remove({ id: SAVED_SERVER_IDS.shopProd })).rejects.toMatchObject({
      code: 'SERVER_IN_USE',
      data: {
        uses: [
          {
            kind: 'projectLink',
            projectId: PROJECT_IDS.shop,
            projectName: 'shop',
            environmentKey: 'production',
          },
        ],
      },
    });
    await core.projects.unlink({
      projectId: PROJECT_IDS.shop,
      environmentKey: 'production',
      applet: 'shared',
      kind: 'server',
      targetId: SAVED_SERVER_IDS.shopProd,
    });
    await core.servers.remove({ id: SAVED_SERVER_IDS.shopProd });
    expect(await core.servers.list()).toEqual([]);
    close();
  });

  it('refuses to remove a Server a connection tunnels through, naming the connection (2.56.0)', async () => {
    const { core, close } = setup();
    const server = await core.servers.create({ draft });
    const connection = await core.connections.get({ id: ids.devMaria });
    await core.connections.save({ draft: { ...connection, sshServerId: server.id } });
    await expect(core.servers.remove({ id: server.id })).rejects.toMatchObject({
      code: 'SERVER_IN_USE',
      data: { uses: [{ kind: 'connection', connectionId: ids.devMaria, connectionName: connection.name }] },
    });
    await core.connections.save({ draft: { ...connection, sshServerId: null } });
    await core.servers.remove({ id: server.id });
    expect(await core.servers.list()).toEqual([]);
    close();
  });

  it('tests a Server through its jump hosts', async () => {
    const { core, close } = setup({ scenario: 'projects' });
    expect(await core.servers.test({ id: SAVED_SERVER_IDS.shopProd })).toEqual({
      ok: true,
      roundTripMs: expect.any(Number) as number,
      hops: 2,
    });
    close();
  });

  it('waits the latency the scenario sets before a test answers', async () => {
    const { core, close } = setup({ scenario: 'slow' });
    const server = await core.servers.create({ draft });
    const t0 = Date.now();
    const result = await core.servers.test({ id: server.id });
    // The call's own latency, then the test's round trip.
    expect(Date.now() - t0).toBeGreaterThanOrEqual(380);
    expect(result.roundTripMs).toBeGreaterThanOrEqual(200);
    close();
  }, 10_000);

  it('fails the test with SSH_AUTH_FAILED in the errors scenario', async () => {
    const { core, close } = setup({ scenario: 'errors' });
    const server = await core.servers.create({ draft });
    await expect(core.servers.test({ id: server.id })).rejects.toMatchObject({ code: 'SSH_AUTH_FAILED' });
    close();
  });

  it('asks for a password it has not stored, and remembers only that one is stored', async () => {
    const { mock, core, close } = setup();
    const server = await core.servers.create({ draft: { ...draft, auth: 'password' } });
    const asked: unknown[] = [];
    core.on('prompt.request', (prompt) => {
      asked.push(prompt);
      if (prompt.kind === 'secret')
        void core.prompts.respond({
          promptId: prompt.promptId,
          response: { kind: 'secret', value: 'hunter2', remember: true },
        });
    });
    await core.servers.test({ id: server.id });
    await core.servers.test({ id: server.id });
    expect(asked).toEqual([
      expect.objectContaining({
        kind: 'secret',
        serverId: server.id,
        connectionId: null,
        secret: 'password',
      }),
    ]);
    expect([...(mock.state.serverSecretsSet.get(server.id) ?? [])]).toEqual(['password']);
    expect(JSON.stringify([...mock.state.savedServers.values()])).not.toContain('hunter2');
    close();
  });

  it('keeps Servers across a reload', async () => {
    const storage = memoryStorage();
    const first = setup({ storage });
    const server = await first.core.servers.create({ draft });
    first.close();
    const second = setup({ storage });
    expect(await second.core.servers.get({ id: server.id })).toEqual(server);
    second.close();
  });
});
