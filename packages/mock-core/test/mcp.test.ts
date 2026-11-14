import { afterEach, describe, expect, it } from 'vitest';

import { ids, setup, until } from './helpers';

// mcp.* in the mock (WP 5.18, 2.39.0): the twin of the core's bridge settings. The mock has no bridge, so no client
// ever connects; "listening" follows the switch.

let teardown: (() => void) | null = null;
afterEach(() => {
  teardown?.();
  teardown = null;
});

function mock() {
  const env = setup();
  teardown = env.close;
  return env;
}

describe('mcp.* in the mock', () => {
  it('starts off: no listener, no clients, no access, every source off', async () => {
    const { core } = mock();
    await expect(core.mcp.status()).resolves.toMatchObject({
      enabled: false,
      listening: false,
      clients: [],
      sources: { findings: false, requests: false, deploys: false },
    });
    await expect(core.mcp.access.list()).resolves.toEqual([]);
    await expect(core.mcp.activity.list({})).resolves.toEqual([]);
  });

  it('turns the bridge on and off, and says so to every window', async () => {
    const { core } = mock();
    const changes: boolean[] = [];
    const off = core.on('mcp.changed', (status) => changes.push(status.enabled));
    await expect(core.mcp.setEnabled({ enabled: true })).resolves.toMatchObject({
      enabled: true,
      listening: true,
    });
    await core.mcp.setEnabled({ enabled: false });
    await until(() => changes.length === 2);
    off();
    expect(changes).toEqual([true, false]);
  });

  it('lists only opted-in connections, and writes need read', async () => {
    const { core } = mock();
    await core.mcp.access.set({ connectionId: ids.localSqlite, read: true, writes: true });
    await core.mcp.access.set({ connectionId: ids.devMaria, read: true, writes: false });
    await core.mcp.access.set({ connectionId: ids.devMaria, read: false, writes: false });
    const access = await core.mcp.access.list();
    expect(access.map((a) => [a.connectionId, a.read, a.writes, a.needsConfirm])).toEqual([
      [ids.localSqlite, true, true, false],
    ]);
  });

  it('refuses writes on a protected connection, and read there without its name', async () => {
    const { core } = mock();
    await expect(
      core.mcp.access.set({ connectionId: ids.prodEu, read: true, writes: true, confirmName: 'prod-eu' }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'protectedEnvironment' } });
    await expect(
      core.mcp.access.set({ connectionId: ids.prodEu, read: true, writes: false }),
    ).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'nameMismatch' },
    });
    await expect(
      core.mcp.access.set({
        connectionId: ids.stagingShop,
        read: true,
        writes: false,
        confirmName: 'prod-eu',
      }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'nameMismatch' } });
    await expect(
      core.mcp.access.set({ connectionId: ids.prodEu, read: true, writes: false, confirmName: 'prod-eu' }),
    ).resolves.toMatchObject({ read: true, writes: false, needsConfirm: false });
  });

  // Review of #430: the tag alone protects, so lowering production's execute rung changes nothing for agents.
  it('a production connection stays protected when its execute rung is lowered to allow', async () => {
    const { core } = mock();
    const { 'safety.ladder': ladder } = await core.settings.get();
    await core.settings.set({
      key: 'safety.ladder',
      value: { ...ladder, production: { ...ladder.production, execute: 'allow' } },
    });
    await expect(
      core.mcp.access.set({ connectionId: ids.prodEu, read: true, writes: true, confirmName: 'prod-eu' }),
    ).rejects.toMatchObject({ data: { reason: 'protectedEnvironment' } });
    await expect(
      core.mcp.access.set({ connectionId: ids.prodEu, read: true, writes: false }),
    ).rejects.toMatchObject({ data: { reason: 'nameMismatch' } });
  });

  it('asks for confirmation again once an opted-in connection becomes protected', async () => {
    const { core } = mock();
    await core.mcp.access.set({ connectionId: ids.devMaria, read: true, writes: true });
    const config = await core.connections.get({ id: ids.devMaria });
    await core.connections.save({ draft: { ...config, environment: 'production' } });
    await expect(core.mcp.access.list()).resolves.toEqual([
      expect.objectContaining({ connectionId: ids.devMaria, read: true, needsConfirm: true }),
    ]);
    await core.mcp.access.set({
      connectionId: ids.devMaria,
      read: true,
      writes: false,
      confirmName: 'dev-maria',
    });
    await expect(core.mcp.access.list()).resolves.toEqual([
      expect.objectContaining({ connectionId: ids.devMaria, writes: false, needsConfirm: false }),
    ]);
  });

  it('treats a connection linked to a production Project environment as protected', async () => {
    const env = setup({ scenario: 'projects' });
    teardown = env.close;
    const { core } = env;
    const projects = await core.projects.list();
    const project = projects.find((p) => p.environments.some((e) => e.tag === 'production'));
    const production = project?.environments.find((e) => e.tag === 'production');
    if (!project || !production) throw new Error('the projects scenario has a production environment');
    await core.projects.link({
      projectId: project.id,
      environmentKey: production.key,
      applet: 'database',
      kind: 'connection',
      targetId: ids.devMaria,
    });
    await expect(
      core.mcp.access.set({ connectionId: ids.devMaria, read: true, writes: true }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'protectedEnvironment' } });
  });

  it('turns sources on one by one', async () => {
    const { core } = mock();
    await expect(core.mcp.sources.set({ source: 'findings', enabled: true })).resolves.toMatchObject({
      sources: { findings: true, requests: false, deploys: false },
    });
  });

  it('gives this computer’s setup snippets, and rotates the token', async () => {
    const { core } = mock();
    const snippets = await core.mcp.snippets();
    expect(snippets.map((s) => s.client).sort()).toEqual(['claudeCode', 'cursor', 'generic']);
    await expect(core.mcp.rotateToken()).resolves.toBeNull();
  });

  it('refuses an unknown connection', async () => {
    const { core } = mock();
    await expect(
      core.mcp.access.set({ connectionId: 'nope', read: true, writes: false }),
    ).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });
});
