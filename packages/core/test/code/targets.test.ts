import { existsSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it, onTestFinished } from 'vitest';

import { planRun, targetIdentity, type RunPlan } from '#core/applets/code/targets';
import { programHash } from '#core/programs/approve';
import { registerSiteTargets, type SiteTargetQuery } from '#core/runtimes';
import { grantProjectFolder } from '../runtime/fakes';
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
  planRun({ code, rollback: false, ...params }, { services: t.core.services, windowId: 'w1' });

describe('planRun', () => {
  it('runs a global scratchpad locally in a folder of its own, without a root', async () => {
    const t = start();
    t.store.settings.set('code.phpBinary', '/no/such/php');
    const planned = await plan(t, {});
    expect(planned).toMatchObject({ root: null, protection: null, scratchpadName: 'scratchpad' });
    expect(existsSync(path.join(t.core.services.paths.tempDir, 'code-global'))).toBe(true);
    expect(planned.target).toMatchObject({ kind: 'failed', status: 'phpNotFound' });
  });

  // ROB-121: the PHP setting runs only once the user approved it; this core has no main process to ask, so it never
  // runs, and the run is refused rather than planned as "php not found".
  it.skipIf(process.platform === 'win32')(
    'refuses a PHP setting no one could approve, running nothing',
    async () => {
      const t = start();
      const php = path.join(t.folder(), 'php');
      writeFileSync(php, '#!/bin/sh\ntouch "$0.ran"\necho 8.3.1\n', { mode: 0o755 });
      t.store.settings.set('code.phpBinary', php);
      await expect(plan(t, {})).rejects.toMatchObject({ code: 'UNSUPPORTED', data: { use: 'php' } });
      expect(existsSync(`${php}.ran`)).toBe(false);
    },
  );

  // B9: Lerd's wrapper, picked and approved, runs code in its container in the same folder; the target says whether the
  // folder is inside the home folder Lerd shares. A fake wrapper: its `lerd` is a shell function, so no real Lerd runs.
  it.skipIf(process.platform === 'win32')(
    'runs through Lerd’s wrapper, knowing whether home holds the folder',
    async () => {
      const t = start();
      const wrapper = path.join(t.folder(), 'php');
      writeFileSync(wrapper, '#!/bin/sh\nlerd() { echo 8.4.15; }\nlerd php "$@"\n', { mode: 0o755 });
      t.store.settings.set('code.phpBinary', wrapper);
      t.store.programApprovals.add(programHash({ use: 'php', name: '', program: wrapper, args: [] }));
      const dir = t.folder();
      const params = { code, rollback: false, target: { kind: 'local', path: dir } } as const;
      const deps = { services: t.core.services, windowId: 'w1' };
      const away = await planRun(params, { ...deps, home: '/nowhere/home' });
      expect(away).toMatchObject({ php: { version: '8.4.15' } });
      expect(away.target).toEqual({ kind: 'local', binary: wrapper, cwd: dir, lerd: { shared: false } });
      const home = await planRun(params, { ...deps, home: path.dirname(dir) });
      expect(home.target).toMatchObject({ lerd: { shared: true } });
      // PHP itself has no such flag.
      t.store.settings.set('code.phpBinary', '/no/such/php');
      expect((await planRun(params, deps)).target).not.toHaveProperty('lerd');
    },
  );

  it('runs "Local folder…" there, with no confirmation', async () => {
    const t = start();
    const dir = t.folder();
    const planned = await plan(t, { target: { kind: 'local', path: dir } });
    expect(planned).toMatchObject({ root: dir, protection: null });
    if (planned.target.kind === 'local') expect(planned.target.cwd).toBe(dir);
    else expect(planned.target).toMatchObject({ kind: 'failed', status: 'phpNotFound' });
    // A folder the user chose that is gone since.
    const gone = t.folder();
    rmSync(gone, { recursive: true });
    expect((await plan(t, { target: { kind: 'local', path: gone } })).target).toEqual({
      kind: 'failed',
      status: 'targetInvalid',
      detail: 'folderMissing',
    });
  });

  it('needs a project grant for a "Local folder…", every time, and none for a global or Project run', async () => {
    const t = start();
    t.store.settings.set('code.phpBinary', '/no/such/php');
    const notChosen = { code: 'INVALID_INPUT', data: { reason: 'notChosen' } };
    const dir = t.folder(false);
    const params = { target: { kind: 'local', path: dir } };
    await expect(plan(t, params)).rejects.toMatchObject(notChosen);
    grantProjectFolder(t.store, dir);
    expect((await plan(t, params)).root).toBe(dir);
    // code.apply re-plans the same params: a grant that went since refuses the Apply.
    t.store.savedPathGrants.remove('project', realpathSync(dir));
    await expect(plan(t, params)).rejects.toMatchObject(notChosen);

    // A Project environment runs in the stored root, and a global run in the core's own folder.
    const { root, id } = await project(t);
    t.store.savedPathGrants.remove('project', realpathSync(root));
    expect((await plan(t, { projectId: id, environmentKey: 'local' })).root).toBe(root);
    expect((await plan(t, {})).root).toBeNull();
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

  it('refuses an environment and a local folder together, which would run unprotected', async () => {
    const t = start();
    const { id } = await project(t);
    const both = plan(t, {
      projectId: id,
      environmentKey: 'production',
      target: { kind: 'local', path: t.folder() },
    });
    await expect(both).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(both).rejects.toThrow('an environment or a local folder, not both');
    await expect(
      plan(t, { projectId: id, target: { kind: 'local', path: t.folder() } }),
    ).resolves.toMatchObject({
      protection: null,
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

  it('never runs an invalid section', async () => {
    const t = start();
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

// Query-lens design §6.1: shared scratchpads get proper names in traces.
// Local sites design §6.3 (WP 13.13): a `sites` environment target and a `{ kind: 'site' }` run target run in the
// site's folder with its PHP and environment, as the sites applet's resolver answers (runtimes/site-targets.ts).
describe('planRun on a site', () => {
  const SITE_ENV = { PATH: '/sites/php/bin:/usr/bin', HOME: '/home/me' };

  /** Registers a resolver that knows the site `siteId` (also as the `local` environment's), until the test ends. */
  function siteResolver(t: ReturnType<typeof start>, siteId: string, version = '8.3.4') {
    const cwd = t.folder();
    const asked: SiteTargetQuery[] = [];
    const unregister = registerSiteTargets((query) => {
      asked.push(query);
      const known = 'siteId' in query ? query.siteId === siteId : query.environmentKey === 'local';
      return Promise.resolve(
        known ? { php: { binary: '/sites/php/bin/php', version }, cwd, env: SITE_ENV } : null,
      );
    });
    onTestFinished(unregister);
    return { cwd, asked };
  }

  it("runs a `sites` environment in its linked site's folder, with its PHP and environment, protected", async () => {
    const t = start();
    const { cwd, asked } = siteResolver(t, 'site-1');
    const shop = await project(t, { environments: { local: { target: 'sites' } } });
    const planned = await plan(t, { projectId: shop.id, environmentKey: 'local' });
    expect(asked).toEqual([{ projectId: shop.id, environmentKey: 'local' }]);
    expect(planned).toMatchObject({
      root: cwd,
      protection: { projectId: shop.id, environmentKey: 'local' },
      php: { version: '8.3.4' },
      target: { kind: 'local', binary: '/sites/php/bin/php', cwd, env: SITE_ENV },
    });
    expect(planned.label).toContain(`site ${cwd}`);
  });

  it('runs a site target by its id, unprotected, in its folder', async () => {
    const t = start();
    const { cwd } = siteResolver(t, 'site-1');
    const planned = await plan(t, { target: { kind: 'site', siteId: 'site-1' } });
    expect(planned).toMatchObject({
      root: cwd,
      protection: null,
      label: `site ${cwd}`,
      target: { kind: 'local', binary: '/sites/php/bin/php', cwd, env: SITE_ENV },
    });
    expect(targetIdentity(planned)).toBe(JSON.stringify(['local', cwd]));
  });

  it('is targetInvalid noSite for an unknown site, and with no resolver at all', async () => {
    const t = start();
    expect((await plan(t, { target: { kind: 'site', siteId: 'nope' } })).target).toEqual({
      kind: 'failed',
      status: 'targetInvalid',
      detail: 'noSite',
    });
    const shop = await project(t, { environments: { local: { target: 'sites', site: 'x' } } });
    expect((await plan(t, { projectId: shop.id, environmentKey: 'local' })).target).toMatchObject({
      status: 'targetInvalid',
      detail: 'noSite',
    });
  });

  it("refuses a site's PHP older than the loader needs", async () => {
    const t = start();
    siteResolver(t, 'site-1', '7.4.33');
    expect((await plan(t, { target: { kind: 'site', siteId: 'site-1' } })).target).toEqual({
      kind: 'failed',
      status: 'phpTooOld',
      detail: '7.4.33',
    });
  });
});

describe('planRun with a shared file', () => {
  it('names the scratchpad after the shared file, without .php', async () => {
    const t = start();
    const { id } = await project(t);
    const planned = await plan(t, {
      projectId: id,
      environmentKey: 'local',
      sharedFileName: 'top-customers.php',
    });
    expect(planned.scratchpadName).toBe('top-customers');
  });
});

// Query-lens design §5.5: Apply refuses a target that changed since its dry run.
describe('targetIdentity', () => {
  const planOf = (target: RunPlan['target']): RunPlan => ({
    target,
    root: null,
    protection: null,
    label: 'x',
    scratchpadName: 'scratchpad',
    php: null,
  });
  const server = { kind: 'server', serverId: 'srv_1', path: '/var/www/shop' } as const;
  const docker = {
    kind: 'docker',
    projectPath: '/code/shop',
    composeFile: null,
    service: 'laravel.test',
    path: '/var/www/html',
  } as const;
  const local = { kind: 'local', binary: '/usr/bin/php', cwd: '/code/shop' } as const;

  it('is stable for equal targets', () => {
    for (const target of [server, docker, local])
      expect(targetIdentity(planOf({ ...target }))).toBe(targetIdentity(planOf(target)));
    expect(targetIdentity(planOf({ ...local, binary: '/opt/php/bin/php' }))).toBe(
      targetIdentity(planOf(local)),
    );
  });

  it('differs when the server, the path, the service or the folder differs', () => {
    const identities = [
      server,
      { ...server, serverId: 'srv_2' },
      { ...server, path: '/var/www/shop/current' },
      docker,
      { ...docker, service: 'worker' },
      { ...docker, composeFile: 'compose.dev.yaml' },
      { ...docker, projectPath: '/code/other' },
      local,
      { ...local, cwd: '/code/other' },
    ].map((target) => targetIdentity(planOf(target)));
    expect(new Set(identities).size).toBe(identities.length);
  });

  it('is null for a plan that cannot run', () => {
    expect(
      targetIdentity(planOf({ kind: 'failed', status: 'targetInvalid', detail: 'noServer' })),
    ).toBeNull();
  });
});
