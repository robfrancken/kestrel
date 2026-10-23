import { readFileSync, rmSync } from 'node:fs';

import { describe, expect, it, vi } from 'vitest';

import { projectFilePath } from '#core/projects/file';
import { useCore } from './core';
import { putProjectFile, serverDraft } from './projects';

// code.environments.* through the core (run-code design §3.3, §10).

const start = useCore();

async function project(t: ReturnType<typeof start>, extra?: Record<string, unknown>) {
  const root = t.folder();
  if (extra) putProjectFile(root, extra);
  const { id } = await t.client.projects.create({ rootPath: root });
  return { root, id };
}

describe('code.environments.list', () => {
  it('defaults to local in every environment', async () => {
    const t = start();
    const { id } = await project(t);
    expect(await t.client.code.environments.list({ projectId: id })).toEqual([
      {
        environmentKey: 'local',
        settings: { target: 'local' },
        source: 'default',
        serverName: null,
        problem: null,
      },
    ]);
    await expect(t.client.code.environments.list({ projectId: 'nope' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('reports each problem', async () => {
    const t = start();
    const { id } = await project(t, {
      code: { environments: { local: { target: 'sites' }, production: { target: 'server', path: '/srv' } } },
    });
    const list = async () =>
      Object.fromEntries(
        (await t.client.code.environments.list({ projectId: id })).map((e) => [e.environmentKey, e]),
      );
    // Local sites design §6.3: no site answers for the environment (no sites resolver here).
    expect((await list())['local']).toMatchObject({ source: 'file', problem: 'noSite' });
    expect((await list())['production']).toMatchObject({ problem: 'noServer', serverName: null });
    const a = t.store.servers.insert(serverDraft({ name: 'prod-a' }));
    const ref = { projectId: id, environmentKey: 'production', applet: 'shared', kind: 'server' };
    await t.client.projects.link({ ...ref, targetId: a.id });
    expect((await list())['production']).toMatchObject({ problem: null, serverName: 'prod-a' });
    const b = t.store.servers.insert(serverDraft({ name: 'prod-b' }));
    await t.client.projects.link({ ...ref, targetId: b.id });
    expect((await list())['production']).toMatchObject({ problem: 'severalServers', serverName: null });
  });

  it('reports an invalid section and a missing folder', async () => {
    const t = start();
    const bad = await project(t, { code: { environments: { local: { target: 'docker' } } } });
    expect((await t.client.code.environments.list({ projectId: bad.id }))[0]?.problem).toBe('invalidSection');
    const gone = await project(t);
    rmSync(gone.root, { recursive: true, force: true });
    expect((await t.client.code.environments.list({ projectId: gone.id }))[0]?.problem).toBe('folderMissing');
  });
});

describe('code.environments.save', () => {
  it('needs the project file and a known environment', async () => {
    const t = start();
    const { id } = await project(t);
    const settings = { target: 'docker' as const, service: 'app', path: '/var/www/html' };
    await expect(
      t.client.code.environments.save({ projectId: id, environmentKey: 'local', settings }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await t.client.projects.writeFile({ projectId: id });
    await expect(
      t.client.code.environments.save({ projectId: id, environmentKey: 'nope', settings }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('rewrites only its entry, keeping the rest of the code section and file', async () => {
    const t = start();
    const { root, id } = await project(t, {
      code: { later: { keep: true }, environments: { production: { target: 'server', path: '/srv' } } },
      deploy: { x: 1 },
    });
    t.events.length = 0;
    await t.client.code.environments.save({
      projectId: id,
      environmentKey: 'local',
      settings: { target: 'docker', service: 'app', path: '/var/www/html' },
    });
    const file = JSON.parse(readFileSync(projectFilePath(root), 'utf8')) as Record<string, unknown>;
    expect(Object.keys(file)).toEqual(['version', 'name', 'environments', 'code', 'deploy']);
    expect(file['code']).toEqual({
      later: { keep: true },
      environments: {
        production: { target: 'server', path: '/srv' },
        local: { target: 'docker', service: 'app', path: '/var/www/html' },
      },
    });
    await vi.waitFor(() =>
      expect(t.of('projects.changed')).toContainEqual({ projectId: id, reason: 'file' }),
    );
    expect((await t.client.code.environments.list({ projectId: id }))[0]).toMatchObject({
      environmentKey: 'local',
      source: 'file',
      settings: { target: 'docker', service: 'app', path: '/var/www/html' },
    });
    await t.client.code.environments.save({ projectId: id, environmentKey: 'production', settings: null });
    expect(
      (JSON.parse(readFileSync(projectFilePath(root), 'utf8')) as { code: { environments: unknown } }).code
        .environments,
    ).toEqual({
      local: { target: 'docker', service: 'app', path: '/var/www/html' },
    });
  });

  it('refuses to edit an invalid code section', async () => {
    const t = start();
    const { id } = await project(t, { code: { environments: { local: { target: 'docker' } } } });
    await expect(
      t.client.code.environments.save({
        projectId: id,
        environmentKey: 'local',
        settings: { target: 'local' },
      }),
    ).rejects.toMatchObject({ code: 'PROJECT_FILE_INVALID' });
  });
});
