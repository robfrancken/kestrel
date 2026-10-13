import { existsSync, rmSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { planRun } from '../../src/applets/code/targets';
import { useCore } from './core';
import { putProjectFile, serverDraft } from './projects';

// planRun (run-code design §3.3, §10): where a run happens and what protects it.

const start = useCore();
const code = '1';

async function project(t: ReturnType<typeof start>, section?: unknown) {
  const root = t.folder();
  putProjectFile(root, section === undefined ? {} : { code: section });
  const created = await t.client.projects.create({ rootPath: root });
  return { root, id: created.id };
}

const plan = (t: ReturnType<typeof start>, params: Record<string, unknown>) =>
  planRun({ code, rollback: false, ...params } as never, { services: t.core.services });

describe('planRun', () => {
  it('runs a global scratchpad locally in a folder of its own, without a root', async () => {
    const t = start();
    t.store.settings.set('code.phpBinary', '/no/such/php');
    const planned = await plan(t, {});
    expect(planned).toMatchObject({ root: null, protection: null, scratchpadName: 'scratchpad' });
    expect(existsSync(path.join(t.core.services.paths.tempDir, 'code-global'))).toBe(true);
    expect(planned.target).toMatchObject({ kind: 'failed', status: 'phpNotFound' });
  });

  it('runs "Local folder…" there, with no confirmation', async () => {
    const t = start();
    const dir = t.folder();
    const planned = await plan(t, { target: { kind: 'local', path: dir } });
    expect(planned).toMatchObject({ root: dir, protection: null });
    if (planned.target.kind === 'local') expect(planned.target.cwd).toBe(dir);
    else expect(planned.target).toMatchObject({ kind: 'failed', status: 'phpNotFound' });
    const gone = path.join(dir, 'gone');
    expect((await plan(t, { target: { kind: 'local', path: gone } })).target).toEqual({
      kind: 'failed',
      status: 'targetInvalid',
      detail: 'folderMissing',
    });
  });

  it('uses the scratchpad name for traces; NOT_FOUND for unknown scratchpads, Projects and environments', async () => {
    const t = start();
    const pad = t.store.codeScratchpads.insert({
      name: 'users',
      code,
      projectId: null,
      environmentKey: null,
    });
    expect((await plan(t, { scratchpadId: pad.id })).scratchpadName).toBe('users');
    await expect(plan(t, { scratchpadId: 'nope' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(plan(t, { projectId: 'nope', environmentKey: 'local' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    const { id } = await project(t);
    await expect(plan(t, { projectId: id, environmentKey: 'nope' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('runs an environment without settings locally in the Project folder, protected', async () => {
    const t = start();
    const { root, id } = await project(t);
    const planned = await plan(t, { projectId: id, environmentKey: 'production' });
    expect(planned).toMatchObject({
      root,
      protection: { projectId: id, environmentKey: 'production' },
      label: `shop · Production (local ${root})`,
    });
  });

  it('runs a server environment on its one linked Server', async () => {
    const t = start();
    const { id } = await project(t, {
      environments: { production: { target: 'server', path: '/var/www/shop' } },
    });
    const env = { projectId: id, environmentKey: 'production' };
    expect((await plan(t, env)).target).toEqual({
      kind: 'failed',
      status: 'targetInvalid',
      detail: 'noServer',
    });
    const server = t.store.servers.insert(serverDraft({ name: 'shop-prod' }));
    await t.client.projects.link({ ...env, applet: 'shared', kind: 'server', targetId: server.id });
    expect(await plan(t, env)).toMatchObject({
      target: { kind: 'server', serverId: server.id, path: '/var/www/shop' },
      root: '/var/www/shop',
      label: 'shop · Production (server shop-prod:/var/www/shop)',
      protection: env,
    });
    const other = t.store.servers.insert(serverDraft({ name: 'shop-prod-2' }));
    await t.client.projects.link({ ...env, applet: 'shared', kind: 'server', targetId: other.id });
    expect((await plan(t, env)).target).toMatchObject({ detail: 'severalServers' });
  });

  it('runs a docker environment from the Project folder', async () => {
    const t = start();
    const { root, id } = await project(t, {
      environments: {
        local: {
          target: 'docker',
          service: 'laravel.test',
          path: '/var/www/html',
          composeFile: 'compose.dev.yaml',
        },
      },
    });
    expect(await plan(t, { projectId: id, environmentKey: 'local' })).toMatchObject({
      target: {
        kind: 'docker',
        projectPath: root,
        composeFile: 'compose.dev.yaml',
        service: 'laravel.test',
        path: '/var/www/html',
      },
      root: '/var/www/html',
    });
  });

  it('never runs the reserved sites target or an invalid section', async () => {
    const t = start();
    const sites = await project(t, { environments: { local: { target: 'sites', site: 'x' } } });
    expect((await plan(t, { projectId: sites.id, environmentKey: 'local' })).target).toMatchObject({
      detail: 'unsupportedTarget',
    });
    const bad = await project(t, { environments: { local: { target: 'server', path: 'relative' } } });
    expect((await plan(t, { projectId: bad.id, environmentKey: 'local' })).target).toMatchObject({
      detail: 'invalidSection',
    });
  });

  it("falls back to the last good file's section when the file turns invalid", async () => {
    const t = start();
    const { root, id } = await project(t, {
      environments: { local: { target: 'docker', service: 'app', path: '/app' } },
    });
    await t.client.projects.get({ projectId: id });
    putProjectFile(root, {}, '{ not json');
    expect((await plan(t, { projectId: id, environmentKey: 'local' })).target).toMatchObject({
      kind: 'docker',
    });
  });

  it('reports a missing Project folder for local and docker targets', async () => {
    const t = start();
    const { root, id } = await project(t);
    rmSync(root, { recursive: true, force: true });
    expect((await plan(t, { projectId: id, environmentKey: 'local' })).target).toMatchObject({
      detail: 'folderMissing',
    });
  });
});
