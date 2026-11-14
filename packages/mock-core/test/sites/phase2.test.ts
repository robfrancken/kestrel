import { SITE_CHECK_IDS } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { SITE_IDS } from '#mock-core/applets/sites/fixtures';
import { sitesOf } from '#mock-core/applets/sites/store';
import { memoryStorage, setup } from '../helpers';

// The rest of the sites applet's Phase 2 in the mock (WP 13.6 with 13.11, 2.28.0): the project file's recipe and its
// approval, personal processes, recipe import, services, the health ladder and its fixes, the Laravel log, and the
// router's URLs. The UI builds against these until the core's WPs 13.8–13.10 land.

let teardown: (() => void) | null = null;
afterEach(() => {
  teardown?.();
  teardown = null;
});

function sites(scenario: 'sites' | 'sites-nodocker' = 'sites') {
  const env = setup({ scenario, storage: memoryStorage() });
  teardown = env.close;
  return env;
}

/** Waits until an asynchronous condition holds (a played process or a step), at most 5 s. */
async function eventually(predicate: () => Promise<boolean>): Promise<void> {
  const started = Date.now();
  while (!(await predicate())) {
    if (Date.now() - started > 5000) throw new Error('Timed out waiting for a condition');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const failure = (promise: Promise<unknown>): Promise<unknown> =>
  promise.then(
    () => null,
    (error: unknown) => error,
  );

describe('the recipe', () => {
  it('reads shop’s project file: a manual horizon that needs approval before it runs', async () => {
    const { core } = sites();
    const recipe = await core.sites.recipe.get({ siteId: SITE_IDS.shop });
    expect(recipe).toMatchObject({ state: 'ok', approval: 'needed', error: null });
    expect(recipe.section?.processes?.['horizon']).toEqual({
      run: ['{php}', 'artisan', 'horizon'],
      start: 'manual',
    });
    expect(recipe.commands).toEqual(['horizon: {php} artisan horizon']);
    const shop = await core.sites.get({ siteId: SITE_IDS.shop });
    expect(shop.recipe).toEqual({ state: 'ok', approval: 'needed' });
    expect(shop.processes.find((p) => p.key === 'horizon')).toMatchObject({
      origin: 'project',
      enabled: false,
    });
  });

  it('counts as approved once a start has asked', async () => {
    const { core } = sites();
    await core.sites.start({ siteId: SITE_IDS.shop });
    expect((await core.sites.recipe.get({ siteId: SITE_IDS.shop })).approval).toBe('approved');
  });

  it('takes personal processes on a site without a Project, with a port, and drops them again', async () => {
    const { core } = sites();
    const added = await core.sites.update({
      siteId: SITE_IDS.blog,
      patch: { processes: { reverb: { run: ['{php}', 'artisan', 'reverb:start'], port: true } } },
    });
    expect(added.processes.find((p) => p.key === 'reverb')).toMatchObject({
      origin: 'personal',
      readiness: 'port',
      preferredPort: expect.any(Number) as number,
    });
    expect(added.recipe).toEqual({ state: 'noProject', approval: 'needed' });
    const dropped = await core.sites.update({
      siteId: SITE_IDS.blog,
      patch: { processes: { reverb: { run: null } } },
    });
    expect(dropped.processes.some((p) => p.key === 'reverb')).toBe(false);
    expect(
      await failure(
        core.sites.update({ siteId: SITE_IDS.blog, patch: { processes: { nope: { enabled: true } } } }),
      ),
    ).toMatchObject({ code: 'NOT_FOUND' });
  });

  it('keeps a personal command as written across a reload, so its approval key holds', async () => {
    const storage = memoryStorage();
    const first = setup({ scenario: 'sites', storage });
    await first.core.sites.update({
      siteId: SITE_IDS.blog,
      patch: { processes: { reverb: { run: ['{php}', 'artisan', 'reverb:start'] } } },
    });
    const before = await first.core.sites.recipe.get({ siteId: SITE_IDS.blog });
    first.close();
    const second = setup({ scenario: 'sites', storage });
    teardown = second.close;
    const after = await second.core.sites.recipe.get({ siteId: SITE_IDS.blog });
    expect(after.commands).toEqual(['reverb: {php} artisan reverb:start']);
    expect(after.commands).toEqual(before.commands);
  });

  it('suggests a recipe from the folder without writing it, and saves only to a Project’s file', async () => {
    const { core } = sites();
    const suggestion = await core.sites.recipe.suggest({ siteId: SITE_IDS.shop });
    expect(Object.keys(suggestion.section.processes ?? {})).toEqual(
      expect.arrayContaining(['web', 'vite', 'queue']),
    );
    expect(suggestion.sources.map((source) => source.kind)).toEqual(
      expect.arrayContaining(['detected', 'composer']),
    );
    expect(
      (await core.sites.recipe.get({ siteId: SITE_IDS.shop })).section?.processes?.['web'],
    ).toBeUndefined();
    const saved = await core.sites.recipe.save({ siteId: SITE_IDS.shop, section: { php: '^8.4' } });
    expect(saved.recipe.state).toBe('ok');
    expect((await core.sites.recipe.get({ siteId: SITE_IDS.shop })).section).toEqual({ php: '^8.4' });
    expect(await failure(core.sites.recipe.save({ siteId: SITE_IDS.blog, section: {} }))).toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'noProject' },
    });
  });
});

describe('services', () => {
  it('lists shop’s compose services, moved to loopback, and starts, stops and reads them', async () => {
    const { core } = sites();
    const listed = await core.sites.services.list({ siteId: SITE_IDS.shop });
    expect(listed).toMatchObject({
      runtime: { tool: 'docker', state: 'ready' },
      source: { kind: 'recipe', file: 'compose.yaml', sail: false },
      loopbackOnly: 'enforced',
    });
    expect(listed.services.map((s) => [s.name, s.state, s.wanted])).toEqual([
      ['mysql', 'stopped', true],
      ['redis', 'stopped', true],
      ['mailpit', 'stopped', true],
    ]);
    expect(listed.services.flatMap((s) => s.ports).every((p) => p.hostIp === '127.0.0.1' && p.loopback)).toBe(
      true,
    );
    const started = await core.sites.services.start({ siteId: SITE_IDS.shop, services: ['mysql'] });
    expect(started.services.find((s) => s.name === 'mysql')).toMatchObject({
      state: 'running',
      startedHere: true,
    });
    const logs = await core.sites.services.logs({ siteId: SITE_IDS.shop, service: 'mysql', tail: 2 });
    expect(logs.lines).toHaveLength(2);
    const stopped = await core.sites.services.stop({ siteId: SITE_IDS.shop });
    expect(stopped.services.every((s) => s.state === 'stopped')).toBe(true);
    expect(
      await failure(core.sites.services.start({ siteId: SITE_IDS.shop, services: ['mongo'] })),
    ).toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'unknownService' },
    });
  });

  it('adds generated services to a site without a compose file: loopback ports, and env lines with no password', async () => {
    const { core } = sites();
    expect((await core.sites.services.list({ siteId: SITE_IDS.blog })).source.kind).toBe('none');
    expect(await failure(core.sites.services.start({ siteId: SITE_IDS.blog }))).toMatchObject({
      data: { reason: 'noComposeFile' },
    });
    const added = await core.sites.services.add({ siteId: SITE_IDS.blog, kinds: ['mysql', 'mailpit'] });
    expect(added.services.source.kind).toBe('generated');
    expect(added.services.services.map((s) => s.name)).toEqual(['mysql', 'mailpit']);
    expect(added.services.services.flatMap((s) => s.ports).every((p) => p.hostIp === '127.0.0.1')).toBe(true);
    const env = Object.fromEntries(added.env.map((line) => [line.key, line.value]));
    expect(env).toMatchObject({
      DB_CONNECTION: 'mysql',
      DB_HOST: '127.0.0.1',
      DB_PASSWORD: '',
      MAIL_MAILER: 'smtp',
    });
  });

  // 2.80.0: a generated UI is behind the router, unless the user edited the generated file: then the tab says so.
  it('lists the web UIs of a generated file the user edited as exposed', async () => {
    const { core, mock } = sites();
    await core.sites.services.add({ siteId: SITE_IDS.blog, kinds: ['mysql', 'mailpit'] });
    expect((await core.sites.services.list({ siteId: SITE_IDS.blog })).exposedUis).toEqual([]);
    sitesOf(mock.state).editedGenerated.add(SITE_IDS.blog);
    expect((await core.sites.services.list({ siteId: SITE_IDS.blog })).exposedUis).toEqual([
      { service: 'mailpit', port: 8025 },
    ]);
  });

  it('says plainly when Docker isn’t installed', async () => {
    const { core } = sites('sites-nodocker');
    const listed = await core.sites.services.list({ siteId: SITE_IDS.shop });
    expect(listed).toMatchObject({ runtime: { tool: null, state: 'notInstalled' }, services: [] });
    expect(await failure(core.sites.services.start({ siteId: SITE_IDS.shop }))).toMatchObject({
      code: 'TOOL_NOT_FOUND',
      data: { reason: 'containerRuntimeNotFound' },
    });
  });
});

describe('the health ladder', () => {
  it('answers in ladder order, with one action on a fixable rung', async () => {
    const { core } = sites();
    const rows = await core.sites.checks({ siteId: SITE_IDS.api });
    const order = rows.map((row) => SITE_CHECK_IDS.indexOf(row.id));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(rows.find((row) => row.id === 'vendor')).toMatchObject({
      state: 'problem',
      problem: 'vendorMissing',
      action: 'composerInstall',
    });
    expect(rows.find((row) => row.id === 'appKey')).toMatchObject({ problem: 'appKeyMissing', action: null });
  });

  it('runs composer install as a task whose log can be followed, then the rung is ok', async () => {
    const { core } = sites();
    const { process } = await core.sites.fixCheck({ siteId: SITE_IDS.api, action: 'composerInstall' });
    expect(process).toBe('task-vendor');
    await eventually(
      async () =>
        (await core.sites.get({ siteId: SITE_IDS.api })).runtime.processes['task-vendor']?.state ===
        'stopped',
    );
    const task = (await core.sites.get({ siteId: SITE_IDS.api })).runtime.processes['task-vendor'];
    expect(task?.exitCode).toBe(0);
    expect(
      (await core.sites.logs.read({ siteId: SITE_IDS.api, process: 'task-vendor' })).lines.length,
    ).toBeGreaterThan(0);
    expect(
      (await core.sites.checks({ siteId: SITE_IDS.api })).find((row) => row.id === 'vendor')?.state,
    ).toBe('ok');
    expect(
      await failure(core.sites.fixCheck({ siteId: SITE_IDS.blog, action: 'copyEnvExample' })),
    ).toMatchObject({
      code: 'INVALID_INPUT',
    });
  });

  it('checks migrations only when asked, and the router once a site runs', async () => {
    const { core } = sites();
    await eventually(async () => (await core.sites.get({ siteId: SITE_IDS.shop })).url !== null);
    const plain = await core.sites.checks({ siteId: SITE_IDS.shop });
    expect(plain.find((row) => row.id === 'migrations')?.state).toBe('skipped');
    expect(plain.find((row) => row.id === 'router')).toMatchObject({ state: 'ok', values: { port: 8180 } });
    const asked = await core.sites.checks({ siteId: SITE_IDS.shop, migrations: true });
    expect(asked.find((row) => row.id === 'migrations')).toMatchObject({
      state: 'warning',
      problem: 'migrationsPending',
      values: { pending: 2 },
    });
  });
});

describe('the Laravel log and the router’s URLs', () => {
  it('reads and follows the app log on a Laravel site, and never clears it', async () => {
    const { core } = sites();
    const page = await core.sites.logs.read({ siteId: SITE_IDS.shop, process: 'app' });
    expect(page.lines.length).toBeGreaterThan(0);
    await core.sites.logs.follow({ siteId: SITE_IDS.shop, process: 'app' });
    expect(await failure(core.sites.logs.clear({ siteId: SITE_IDS.shop, process: 'app' }))).toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'readOnlyLog' },
    });
    expect(await failure(core.sites.logs.read({ siteId: SITE_IDS.blog, process: 'app' }))).toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('serves running sites at their *.localhost names, with the direct URL one click away', async () => {
    const { core } = sites();
    await eventually(async () => (await core.sites.get({ siteId: SITE_IDS.featureX })).url !== null);
    const shop = await core.sites.get({ siteId: SITE_IDS.shop });
    expect(shop.url).toBe('http://shop.localhost:8180');
    expect(shop.directUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect((await core.sites.get({ siteId: SITE_IDS.featureX })).url).toBe(
      'http://feature-x.shop.localhost:8180',
    );
    expect((await core.sites.get({ siteId: SITE_IDS.blog })).directUrl).toBeNull();
  });
});
