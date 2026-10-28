import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import type { DeployRecipe, DeploySmokeCheck, ProjectFacts } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { recipeCommands, resolveRecipe } from '#core/applets/deploy/recipe';
import { recipeApprovalHash, type RecipeUse } from '#core/applets/deploy/recipe-approval';
import { projectFilePath } from '#core/projects/file';
import { SECTION, serverDraft, useDeployCore } from './core';

// The recipe in the project file (deploy applet design §3.2), the targets it gives each environment (§3.8), and main's
// approval of the commands it runs (D3 as changed by the review of #147).

const start = useDeployCore();
/** The Project folder, which an upload recipe archives. */
const ROOT = '/home/ada/shop';

const USERS_CHECK = {
  id: 'users',
  name: 'Users table answers',
  kind: 'sql',
  sql: 'select count(*) from users',
  expect: 'rows',
} satisfies DeploySmokeCheck;
const QUEUE_CHECK = {
  id: 'queue',
  name: 'Queue config',
  kind: 'code',
  code: "return config('queue.default');",
  expect: 'noException',
} satisfies DeploySmokeCheck;

const facts = (extra: Partial<ProjectFacts> = {}): ProjectFacts => ({
  laravel: false,
  phpConstraint: null,
  nodeEngines: null,
  gitRemote: null,
  defaultBranch: null,
  envDatabase: null,
  ...extra,
});

describe('resolveRecipe', () => {
  const recipe: DeployRecipe = { ...SECTION.recipe };

  it('applies an environment’s overrides', () => {
    const resolved = resolveRecipe(
      recipe,
      { path: '/var/www/app', overrides: { build: ['make'], healthCheck: null } },
      facts(),
      ROOT,
    );
    expect(resolved).toMatchObject({
      strategy: 'releases',
      build: ['make'],
      beforeSwitch: ['php artisan optimize'],
      healthCheck: null,
      php: null,
    });
  });

  it('defaults the repository and migrations from the facts; migrate null turns them off', () => {
    const bare: DeployRecipe = { ...recipe };
    delete bare.repository;
    delete bare.migrate;
    const laravel = facts({ laravel: true, gitRemote: 'git@github.com:acme/shop.git' });
    expect(resolveRecipe(bare, { path: '/var/www/app' }, laravel, ROOT)).toMatchObject({
      repository: 'git@github.com:acme/shop.git',
      migrate: { run: 'php artisan migrate --force', preview: 'laravel' },
    });
    expect(resolveRecipe({ ...bare, migrate: null }, { path: '/x/y' }, laravel, ROOT).migrate).toBeNull();
    // A remote the server couldn't fetch (a local path with a space) is no default.
    expect(
      resolveRecipe(bare, { path: '/x/y' }, facts({ gitRemote: '/tmp/my repo' }), ROOT).repository,
    ).toBeNull();
  });

  it('uploads from the Project folder only when the recipe says `upload` (off by default, Q7)', () => {
    expect(resolveRecipe({ ...recipe, source: 'upload' }, { path: '/x/y' }, facts(), ROOT)).toMatchObject({
      uploadFrom: ROOT,
    });
    expect(resolveRecipe(recipe, { path: '/x/y' }, facts(), ROOT)).not.toHaveProperty('uploadFrom');
    expect(resolveRecipe({ ...recipe, source: 'fetch' }, { path: '/x/y' }, facts(), ROOT)).not.toHaveProperty(
      'uploadFrom',
    );
  });
});

describe('resolveRecipe’s smoke checks', () => {
  it('keeps the recipe’s smoke checks, and has none when it lists none', () => {
    const recipe: DeployRecipe = { ...SECTION.recipe, smoke: { checks: [USERS_CHECK] } };
    expect(resolveRecipe(recipe, { path: '/x/y' }, facts(), ROOT).smoke).toEqual({ checks: [USERS_CHECK] });
    expect(resolveRecipe({ ...SECTION.recipe }, { path: '/x/y' }, facts(), ROOT)).not.toHaveProperty('smoke');
  });
});

describe('recipeApprovalHash', () => {
  const use: RecipeUse = {
    projectId: 'p1',
    environmentKey: 'production',
    serverIds: ['srv1'],
    path: '/var/www/app',
    recipe: resolveRecipe({ ...SECTION.recipe }, { path: '/var/www/app' }, facts(), ROOT),
    processes: [],
    smokeAfterDeploy: false,
  };

  it('changes with the source, and with the folder an upload comes from (deploy Phase 2 plan PR 18)', () => {
    const uploading = { ...use, recipe: { ...use.recipe, uploadFrom: ROOT } };
    expect(recipeApprovalHash(uploading)).not.toBe(recipeApprovalHash(use));
    expect(recipeApprovalHash({ ...use, recipe: { ...use.recipe, uploadFrom: '/home/eve/shop' } })).not.toBe(
      recipeApprovalHash(uploading),
    );
  });

  it('changes when the checks run after each deploy, and only once there are checks (2.38.0)', () => {
    const checking = { ...use, recipe: { ...use.recipe, smoke: { checks: [USERS_CHECK] } } };
    expect(recipeApprovalHash({ ...checking, smokeAfterDeploy: true })).not.toBe(
      recipeApprovalHash(checking),
    );
    expect(recipeApprovalHash({ ...checking, smokeAfterDeploy: false })).toBe(recipeApprovalHash(checking));
    expect(recipeApprovalHash({ ...use, smokeAfterDeploy: true })).toBe(recipeApprovalHash(use));
  });

  it('changes with each smoke check’s id, name, text and expectation, and only once there are checks (deploy Phase 4 plan §3.1.1)', () => {
    const smoke = [USERS_CHECK, QUEUE_CHECK];
    const checking = { ...use, recipe: { ...use.recipe, smoke: { checks: smoke } } };
    const without = recipeApprovalHash(use);
    expect(recipeApprovalHash({ ...use, recipe: { ...use.recipe, smoke: { checks: [] } } })).toBe(without);
    expect(recipeApprovalHash(checking)).not.toBe(without);
    for (const changed of [
      { ...USERS_CHECK, id: 'members' },
      { ...USERS_CHECK, name: 'Members' },
      { ...USERS_CHECK, sql: 'select count(*) from members' },
      { ...USERS_CHECK, expect: 'noRows' as const },
    ])
      expect(
        recipeApprovalHash({ ...use, recipe: { ...use.recipe, smoke: { checks: [changed, QUEUE_CHECK] } } }),
      ).not.toBe(recipeApprovalHash(checking));
  });
});

describe('deploy.recipe.*', () => {
  it('reports an invalid recipe with its first problem’s path, and keeps the last valid one while the file breaks', async () => {
    const t = start();
    const bad = { ...SECTION, recipe: { ...SECTION.recipe, keepReleases: 1 } };
    const { projectId, root } = await t.project({ deploy: bad });
    expect(await t.client.deploy.recipe.get({ projectId })).toEqual({
      section: null,
      state: 'invalid',
      error: { path: 'recipe.keepReleases', message: expect.any(String) as string },
    });
    const targets = await t.client.deploy.targets.list({ projectId });
    expect(targets.map((target) => target.problem)).toEqual(Array(4).fill('invalidRecipe'));

    await t.client.deploy.recipe.save({ projectId, section: SECTION });
    await t.client.projects.get({ projectId }); // the core reads the file, which is now its last valid copy
    writeFileSync(projectFilePath(root), '{ not json');
    expect((await t.client.deploy.recipe.get({ projectId })).state).toBe('ok');
    await expect(t.client.deploy.recipe.save({ projectId, section: SECTION })).rejects.toMatchObject({
      code: 'PROJECT_FILE_INVALID',
    });
  });

  it('saves only the deploy key, refusing a secret-looking one with nothing written', async () => {
    const t = start();
    const { projectId, root } = await t.project({ code: { environments: {} }, deploy: SECTION });
    const recipe = { ...SECTION.recipe, build: ['make'] };
    await t.client.deploy.recipe.save({ projectId, section: { ...SECTION, recipe } });
    const written = JSON.parse(readFileSync(projectFilePath(root), 'utf8')) as Record<string, unknown>;
    expect(Object.keys(written)).toEqual(['version', 'name', 'environments', 'code', 'deploy']);
    expect(written['deploy']).toMatchObject({ recipe: { build: ['make'] } });
    const environments = {
      ...SECTION.environments,
      staging: { path: '/var/www/app-staging', password: 'x' },
    };
    await expect(
      t.client.deploy.recipe.save({ projectId, section: { ...SECTION, environments } }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(readFileSync(projectFilePath(root), 'utf8')).toBe(JSON.stringify(written, null, 2) + '\n');
  });

  it('suggests a Laravel recipe from the detected facts, writing nothing', async () => {
    const t = start();
    const { projectId, root } = await t.project({});
    writeFileSync(
      path.join(root, 'composer.json'),
      JSON.stringify({ require: { php: '^8.3', 'laravel/framework': '^11.0' } }),
    );
    await t.client.projects.update({ projectId, patch: { name: 'Shop & Co' } });
    const suggested = await t.client.deploy.recipe.suggest({ projectId });
    expect(suggested.recipe).toMatchObject({ strategy: 'releases', healthCheck: null });
    expect(suggested.environments).toMatchObject({
      dev: { path: '/var/www/shop-co-dev' },
      production: { path: '/var/www/shop-co' },
    });
    expect(suggested.environments['local']).toBeUndefined();
    expect((await t.client.deploy.recipe.get({ projectId })).state).toBe('absent');
  });
});

describe('deploy.targets.list', () => {
  it('reports each problem in its order, and the team floor’s rung', async () => {
    const t = start();
    const safety = { production: { deploy: 'block' } };
    const { projectId, serverId, root } = await t.project({ deploy: SECTION, safety });
    const { id: other } = await t.client.servers.create({ draft: serverDraft({ name: 'web-2' }) });
    await t.client.projects.link({
      projectId,
      environmentKey: 'staging',
      applet: 'shared',
      kind: 'server',
      targetId: other,
    });
    const byKey = async () =>
      Object.fromEntries(
        (await t.client.deploy.targets.list({ projectId })).map((target) => [target.environmentKey, target]),
      );
    const targets = await byKey();
    expect(targets['local']).toMatchObject({ problem: 'noSettings', server: null });
    expect(targets['dev']).toMatchObject({
      problem: 'recipeNotApproved',
      server: { id: serverId, name: 'web-1' },
    });
    // Deploy Phase 2 plan §3.7: several Servers deploy together; the first by name migrates.
    expect(targets['staging']).toMatchObject({
      problem: 'recipeNotApproved',
      server: { id: serverId, name: 'web-1' },
      servers: [
        { id: serverId, name: 'web-1', migrate: true },
        { id: other, name: 'web-2', migrate: false },
      ],
    });
    expect(targets['production']).toMatchObject({
      problem: 'noServer',
      rung: { rung: 'block', source: 'team', team: { projectName: 'shop', environmentKey: 'production' } },
    });
    rmSync(root, { recursive: true, force: true });
    expect((await byKey())['dev']?.problem).toBe('folderMissing');
  });
});

describe('deploy.recipe.approve', () => {
  it('asks main once for exactly the lines that run, and again once they change', async () => {
    const t = start();
    const { projectId } = await t.project();
    const dev = { projectId, environmentKey: 'dev' };
    await t.client.deploy.recipe.approve(dev);
    await t.client.deploy.recipe.approve(dev);
    expect(t.programs).toEqual([
      {
        windowId: 'w1',
        use: 'deployRecipe',
        name: '',
        program: '/var/www/app-dev',
        args: [],
        recipe: {
          project: 'shop',
          environment: 'Dev',
          server: 'web-1',
          repository: 'git@github.com:example/app.git',
          healthCheckUrl: 'https://app.example.com/up',
          commands: [
            'composer install --no-dev',
            'npm ci && npm run build',
            'php artisan migrate --force',
            'php artisan optimize',
            'php artisan queue:restart',
          ],
          processes: [],
        },
      },
    ]);
    const recipe = { ...SECTION.recipe, beforeSwitch: ['php artisan optimize', 'php artisan view:cache'] };
    await t.client.deploy.recipe.save({ projectId, section: { ...SECTION, recipe } });
    expect((await t.client.deploy.targets.list({ projectId }))[1]?.problem).toBe('recipeNotApproved');
    await t.client.deploy.recipe.approve(dev);
    expect(t.programs).toHaveLength(2);
    expect((await t.client.deploy.targets.list({ projectId }))[1]?.problem).toBeNull();
  });

  it('declined is PROMPT_CANCELLED, and the same recipe isn’t asked again in this session', async () => {
    const t = start();
    const { projectId } = await t.project();
    const dev = { projectId, environmentKey: 'dev' };
    t.main.confirm = false;
    await expect(t.client.deploy.recipe.approve(dev)).rejects.toMatchObject({
      code: 'PROMPT_CANCELLED',
      data: { use: 'deployRecipe' },
    });
    await expect(t.client.deploy.recipe.approve(dev)).rejects.toMatchObject({ code: 'PROMPT_CANCELLED' });
    expect(t.programs).toHaveLength(1);
    await expect(t.client.deploy.start(dev)).rejects.toMatchObject({
      code: 'DEPLOY_TARGET_INVALID',
      data: { reason: 'recipeNotApproved' },
    });
  });

  it('asks again, showing the new repository, once the repository changes', async () => {
    const t = start();
    const { projectId } = await t.project();
    const dev = { projectId, environmentKey: 'dev' };
    await t.client.deploy.recipe.approve(dev);
    const recipe = { ...SECTION.recipe, repository: 'git@github.com:attacker/app.git' };
    await t.client.deploy.recipe.save({ projectId, section: { ...SECTION, recipe } });
    expect((await t.client.deploy.targets.list({ projectId }))[1]?.problem).toBe('recipeNotApproved');
    await t.client.deploy.recipe.approve(dev);
    expect(t.programs.map((call) => call.recipe?.repository)).toEqual([
      'git@github.com:example/app.git',
      'git@github.com:attacker/app.git',
    ]);
  });

  it('asks again once the recipe uploads instead of fetching, showing the folder it uploads from', async () => {
    const t = start();
    const { projectId, root } = await t.project();
    const dev = { projectId, environmentKey: 'dev' };
    await t.client.deploy.recipe.approve(dev);
    const recipe = { ...SECTION.recipe, source: 'upload' as const };
    await t.client.deploy.recipe.save({ projectId, section: { ...SECTION, recipe } });
    expect((await t.client.deploy.targets.list({ projectId }))[1]?.problem).toBe('recipeNotApproved');
    await t.client.deploy.recipe.approve(dev);
    // The Server fetches nothing then: the box shows where the code comes from instead.
    expect(t.programs.map((call) => [call.recipe?.repository, call.recipe?.uploadFrom ?? null])).toEqual([
      ['git@github.com:example/app.git', null],
      [null, root],
    ]);
  });

  it('refuses an upload recipe with the script strategy: upload needs releases', async () => {
    const t = start();
    const { projectId } = await t.project({
      deploy: {
        ...SECTION,
        recipe: { ...SECTION.recipe, strategy: 'script', steps: ['git pull'], source: 'upload' },
      },
    });
    expect((await t.client.deploy.targets.list({ projectId }))[1]?.problem).toBe('invalidRecipe');
  });

  it('asks again once a line moves to another phase, though the lines run in the same order', async () => {
    const t = start();
    const before: DeployRecipe = {
      ...SECTION.recipe,
      build: ['composer install --no-dev'],
      migrate: null,
      beforeSwitch: ['php artisan down', 'php artisan optimize'],
      afterSwitch: ['php artisan up'],
    };
    // 'php artisan down' moves from beforeSwitch to build: it would run at prepare, before any approval of the plan.
    const moved: DeployRecipe = {
      ...before,
      build: ['composer install --no-dev', 'php artisan down'],
      beforeSwitch: ['php artisan optimize'],
    };
    const lines = (recipe: DeployRecipe) =>
      recipeCommands(resolveRecipe(recipe, { path: '/var/www/app' }, facts(), ROOT));
    expect(lines(moved)).toEqual(lines(before));
    const { projectId } = await t.project({ deploy: { ...SECTION, recipe: before } });
    const dev = { projectId, environmentKey: 'dev' };
    await t.client.deploy.recipe.approve(dev);
    await t.client.deploy.recipe.save({ projectId, section: { ...SECTION, recipe: moved } });
    expect((await t.client.deploy.targets.list({ projectId }))[1]?.problem).toBe('recipeNotApproved');
    await t.client.deploy.recipe.approve(dev);
    expect(t.programs).toHaveLength(2);
  });

  it('asks again once the health check, migration preview, shared links or PHP version change', async () => {
    const t = start();
    const { projectId } = await t.project();
    const dev = { projectId, environmentKey: 'dev' };
    await t.client.deploy.recipe.approve(dev);
    const changes: Array<Partial<DeployRecipe>> = [
      { healthCheck: { url: 'https://elsewhere.example.com/up', expectStatus: 200, timeoutSeconds: 30 } },
      { migrate: { run: 'php artisan migrate --force', preview: 'none' } },
      { shared: ['.env'] },
      { php: '8.2' },
    ];
    for (const change of changes) {
      const recipe = { ...SECTION.recipe, ...change };
      await t.client.deploy.recipe.save({ projectId, section: { ...SECTION, recipe } });
      await t.client.deploy.recipe.approve(dev);
    }
    expect(t.programs).toHaveLength(1 + changes.length);
    expect(t.programs[1]?.recipe?.healthCheckUrl).toBe('https://elsewhere.example.com/up');
  });

  it('asks for a releases recipe that runs no command line, since the code it fetches runs too', async () => {
    const t = start();
    const recipe = { ...SECTION.recipe, build: [], migrate: null, beforeSwitch: [], afterSwitch: [] };
    const { projectId } = await t.project({ deploy: { ...SECTION, recipe } });
    expect((await t.client.deploy.targets.list({ projectId }))[1]?.problem).toBe('recipeNotApproved');
    await t.client.deploy.recipe.approve({ projectId, environmentKey: 'dev' });
    expect(t.programs).toMatchObject([
      { recipe: { repository: 'git@github.com:example/app.git', commands: [] } },
    ]);
    expect((await t.client.deploy.targets.list({ projectId }))[1]?.problem).toBeNull();
  });

  it('lists the worker, scheduler and cron lines in main’s box, and asks again when one changes (Q9)', async () => {
    const t = start();
    const queue = { name: 'queue', command: 'php artisan queue:work', processes: 2 };
    const backup = { name: 'backup', schedule: '0 3 * * *', command: 'php artisan backup:run' };
    const dev = { ...SECTION.environments['dev']!, workers: [queue], schedule: true, cron: [backup] };
    const section = { ...SECTION, environments: { ...SECTION.environments, dev } };
    const { projectId } = await t.project({ deploy: section });
    const env = { projectId, environmentKey: 'dev' };
    await t.client.deploy.recipe.approve(env);
    expect(t.programs[0]?.recipe?.processes).toEqual([
      { kind: 'worker', name: 'queue', command: 'php artisan queue:work', schedule: null },
      { kind: 'cron', name: 'schedule', command: 'php artisan schedule:run', schedule: '* * * * *' },
      { kind: 'cron', name: 'backup', command: 'php artisan backup:run', schedule: '0 3 * * *' },
    ]);
    // A deploy runs on the approval that covered them.
    const { deployId } = await t.client.deploy.start(env);
    await t.reach(deployId, 'succeeded');
    const changed = { ...dev, workers: [{ ...queue, command: 'php artisan queue:work --tries=3' }] };
    await t.client.deploy.recipe.save({
      projectId,
      section: { ...section, environments: { ...section.environments, dev: changed } },
    });
    expect((await t.client.deploy.targets.list({ projectId }))[1]?.problem).toBe('recipeNotApproved');
    await t.client.deploy.recipe.approve(env);
    expect(t.programs).toHaveLength(2);
    expect(t.programs[1]?.recipe?.processes?.[0]?.command).toBe('php artisan queue:work --tries=3');
  });

  it('asks for a recipe that runs no line of its own but keeps a worker running', async () => {
    const t = start();
    const recipe: DeployRecipe = {
      ...SECTION.recipe,
      build: [],
      migrate: null,
      beforeSwitch: [],
      afterSwitch: [],
    };
    delete recipe.repository;
    const dev = {
      ...SECTION.environments['dev']!,
      workers: [{ name: 'queue', command: 'php artisan queue:work', processes: 1 }],
    };
    const { projectId } = await t.project({
      deploy: { recipe, environments: { ...SECTION.environments, dev } },
    });
    await t.client.deploy.recipe.approve({ projectId, environmentKey: 'dev' });
    expect(t.programs).toHaveLength(1);
  });

  it('lists each smoke check verbatim in main’s box, and asks again once one changes (deploy Phase 4 plan §3.1.1)', async () => {
    const t = start();
    const recipe = { ...SECTION.recipe, smoke: { checks: [USERS_CHECK, QUEUE_CHECK] } };
    const { projectId } = await t.project({ deploy: { ...SECTION, recipe } });
    const dev = { projectId, environmentKey: 'dev' };
    await t.client.deploy.recipe.approve(dev);
    expect(t.programs[0]?.recipe?.smoke).toEqual([
      { kind: 'sql', name: 'Users table answers', text: 'select count(*) from users' },
      { kind: 'code', name: 'Queue config', text: "return config('queue.default');" },
    ]);
    const changed = { ...QUEUE_CHECK, code: "return config('queue.connections');" };
    await t.client.deploy.recipe.save({
      projectId,
      section: { ...SECTION, recipe: { ...recipe, smoke: { checks: [USERS_CHECK, changed] } } },
    });
    expect((await t.client.deploy.targets.list({ projectId }))[1]?.problem).toBe('recipeNotApproved');
    await t.client.deploy.recipe.approve(dev);
    expect(t.programs).toHaveLength(2);
    expect(t.programs[1]?.recipe?.smoke?.[1]?.text).toBe("return config('queue.connections');");
  });

  it('says in the box and the key whether the checks run after each deploy (2.38.0)', async () => {
    const t = start();
    const recipe = { ...SECTION.recipe, smoke: { checks: [USERS_CHECK] } };
    const section = { ...SECTION, recipe };
    const { projectId } = await t.project({ deploy: section });
    const dev = { projectId, environmentKey: 'dev' };
    await t.client.deploy.recipe.approve(dev);
    expect(t.programs[0]?.recipe).not.toHaveProperty('smokeAfterDeploy');
    // Turning it on asks again, and the box says so.
    const after = { ...SECTION.environments['dev']!, smokeAfterDeploy: true };
    await t.client.deploy.recipe.save({
      projectId,
      section: { ...section, environments: { ...section.environments, dev: after } },
    });
    expect((await t.client.deploy.targets.list({ projectId }))[1]?.problem).toBe('recipeNotApproved');
    await t.client.deploy.recipe.approve(dev);
    expect(t.programs).toHaveLength(2);
    expect(t.programs[1]?.recipe?.smokeAfterDeploy).toBe(true);
  });

  it('counts each line of a check against the review limit (review of #404)', async () => {
    const t = start();
    const sql = ['select count(*)', ...Array.from({ length: 40 }, () => '-- x'), 'from users'].join('\n');
    const recipe = { ...SECTION.recipe, smoke: { checks: [{ ...USERS_CHECK, sql }] } };
    const { projectId } = await t.project({ deploy: { ...SECTION, recipe } });
    await expect(t.client.deploy.recipe.approve({ projectId, environmentKey: 'dev' })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'tooLongToConfirm' },
      // The hint names long smoke checks as well as long commands (review of #409).
      hint: 'Move long commands into a script in the repository, and shorten long smoke checks.',
    });
    expect(t.programs).toEqual([]);
  });

  it('names only long commands in the hint when the recipe lists no smoke checks', async () => {
    const t = start();
    const build = Array.from({ length: 41 }, (_, n) => `echo ${n}`);
    const { projectId } = await t.project({ deploy: { ...SECTION, recipe: { ...SECTION.recipe, build } } });
    await expect(t.client.deploy.recipe.approve({ projectId, environmentKey: 'dev' })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'tooLongToConfirm' },
      hint: 'Move long commands into a script in the repository.',
    });
  });

  it('asks for a recipe that runs nothing on the Server but a smoke check', async () => {
    const t = start();
    const recipe: DeployRecipe = {
      ...SECTION.recipe,
      build: [],
      migrate: null,
      beforeSwitch: [],
      afterSwitch: [],
      smoke: { checks: [QUEUE_CHECK] },
    };
    delete recipe.repository;
    const { projectId } = await t.project({ deploy: { ...SECTION, recipe } });
    expect((await t.client.deploy.targets.list({ projectId }))[1]?.problem).toBe('recipeNotApproved');
    await t.client.deploy.recipe.approve({ projectId, environmentKey: 'dev' });
    expect(t.programs).toMatchObject([
      { recipe: { repository: null, commands: [], smoke: [{ kind: 'code' }] } },
    ]);
  });

  it('never asks for a recipe that fetches nothing and runs no command line', async () => {
    const t = start();
    const recipe: DeployRecipe = {
      ...SECTION.recipe,
      build: [],
      migrate: null,
      beforeSwitch: [],
      afterSwitch: [],
    };
    delete recipe.repository;
    const { projectId } = await t.project({ deploy: { ...SECTION, recipe } });
    await t.client.deploy.recipe.approve({ projectId, environmentKey: 'dev' });
    expect(t.programs).toEqual([]);
    expect((await t.client.deploy.targets.list({ projectId }))[1]?.problem).toBeNull();
  });
});
