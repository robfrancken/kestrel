import { DeployTimelineDataSchema, type DeployRunState, type PromptRequest } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import { afterEach, describe, expect, it } from 'vitest';

import { FAKE_FOLDERS, PROJECT_IDS, SAVED_SERVER_IDS } from '#mock-core/testing';
import { setup } from '../helpers';

// The deploy applet's mock (WP 15.4) beyond the contract cases: the deploy scenario's fixtures, a section that doesn't
// validate, recipe approval, the failure refs, the script strategy, plan expiry and a stale lock.

const SHOP = PROJECT_IDS.shop;
const staging = { projectId: SHOP, environmentKey: 'staging' };
const production = { projectId: SHOP, environmentKey: 'production' };

let teardown: (() => void) | null = null;
afterEach(() => teardown?.());

function open(scenario: 'deploy' | 'projects', clock?: { at: number }) {
  const opened = setup({ scenario, ...(clock ? { now: () => new Date(clock.at) } : {}) });
  teardown = opened.close;
  return opened;
}

async function reach(core: CoreClient, deployId: string, state: DeployRunState) {
  const started = Date.now();
  for (;;) {
    const run = await core.deploy.runs.get({ deployId });
    if (run.state === state) return run;
    if (Date.now() - started > 5000) throw new Error(`Deploy ${deployId} is ${run.state}, not ${state}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** Confirms every confirm prompt, typing what a typed one expects; records the prompts. */
function confirmAll(core: CoreClient): { off: () => void; seen: PromptRequest[] } {
  const seen: PromptRequest[] = [];
  const off = core.on('prompt.request', (prompt) => {
    seen.push(prompt);
    if (prompt.kind === 'confirm')
      void core.prompts.respond({
        promptId: prompt.promptId,
        response: {
          kind: 'confirm',
          confirmed: true,
          ...(prompt.typed ? { typedText: prompt.typed.expected } : {}),
        },
      });
  });
  return { off, seen };
}

describe('the deploy scenario', () => {
  it("links shop-staging to shop's staging and seeds releases, history, runs and a stale lock", async () => {
    const { core } = open('deploy');
    const targets = await core.deploy.targets.list({ projectId: SHOP });
    expect(
      targets.map((t) => [t.environmentKey, t.problem, t.server?.name ?? null, t.rung.rung, t.rung.source]),
    ).toEqual([
      ['local', 'noSettings', null, 'allow', 'default'],
      ['staging', null, 'shop-staging', 'confirm', 'default'],
      ['production', 'recipeNotApproved', 'shop-prod', 'block', 'team'],
      ['fleet', null, 'web-1', 'typed', 'team'], // deploy Phase 2 plan §5.7
    ]);
    expect(targets[1]?.lastRun).toMatchObject({ state: 'failed', failedStep: 'build:2' });

    const { runs } = await core.deploy.runs.list({ projectId: SHOP });
    expect(runs.map((r) => [r.state, r.serverId])).toEqual([
      ['failed', SAVED_SERVER_IDS.shopStaging],
      ['succeeded', SAVED_SERVER_IDS.shopStaging],
    ]);
    for (const run of runs) await core.deploy.runs.get({ deployId: run.deployId }); // validated against the schema
    expect((await core.deploy.runs.log({ deployId: runs[0]!.deployId, offset: 0 })).text).toContain(
      'npm ERR!',
    );

    const releases = await core.deploy.releases.list(staging);
    expect(releases.releases).toMatchObject({ truncated: false });
    expect(releases.releases.items).toHaveLength(3);
    expect(releases.current).toBe(runs[1]!.releaseId);
    expect(releases.history.items.map((h) => [h.by, h.outcome])).toEqual([
      ['dev', 'failed'],
      ['dev', 'succeeded'],
      ['sam', 'succeeded'],
      ['sam', 'succeeded'],
    ]);
    const lock = (await core.deploy.inspect(production)).find((c) => c.id === 'lock');
    expect(lock).toMatchObject({ status: 'warn', lock: { by: 'sam', state: 'prepared', breakable: true } });

    const { events } = await core.timeline.list({
      projectId: SHOP,
      filter: { applet: 'deploy', kind: 'deploy' },
    });
    expect(events.map((e) => [e.id, e.outcome])).toEqual([['tl_seed_deploy_1', 'ok']]);
    expect(DeployTimelineDataSchema.safeParse(events[0]!.data).success).toBe(true);
  });

  it('plans the pending destructive migration and the commits since the live release', async () => {
    const { core } = open('deploy');
    const { deployId } = await core.deploy.start(staging);
    const { plan } = await reach(core, deployId, 'awaitingApproval');
    expect(plan?.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(plan?.commits.map((c) => c.subject)).toEqual([
      'Show the shipping date on order pages',
      'Drop the legacy sessions table',
    ]);
    expect(plan?.migrations).toMatchObject({ status: 'pending', driver: 'mysql', tableMissing: false });
    expect(plan?.migrations.pending.map((m) => m.statements.map((s) => s.flags))).toEqual([[['drop']]]);
    expect(plan?.warnings).toEqual(['destructiveMigrations']);
    expect(plan?.serverReaches).toEqual(['github.com:22', 'repo.packagist.org', 'registry.npmjs.org']);
    expect(plan?.steps.find((s) => s.id === 'health')).toBeDefined();
  });

  it('starts the other scenarios without shop-staging', () => {
    const { mock } = open('projects');
    expect(mock.state.savedServers.has(SAVED_SERVER_IDS.shopStaging)).toBe(false);
  });
});

describe('deploy.* in the mock', () => {
  it('reports a section that does not validate, with the path of its first problem', async () => {
    const { core, mock } = open('projects');
    const shop = FAKE_FOLDERS.find((f) => f.rootPath === '/Users/dev/Code/shop')!;
    if (shop.file.state !== 'ok') throw new Error('unreachable');
    mock.state.projectFiles.set(shop.rootPath, {
      ...shop.file.file,
      deploy: { recipe: { keepReleases: 1 }, environments: {} },
    });
    expect(await core.deploy.recipe.get({ projectId: SHOP })).toEqual({
      section: null,
      state: 'invalid',
      error: { path: 'recipe.keepReleases', message: expect.any(String) as unknown },
    });
    expect((await core.deploy.targets.list({ projectId: SHOP })).map((t) => t.problem)).toEqual([
      'invalidRecipe',
      'invalidRecipe',
      'invalidRecipe',
    ]);
    const section = await core.deploy.recipe.suggest({ projectId: PROJECT_IDS.broken });
    await expect(core.deploy.recipe.save({ projectId: PROJECT_IDS.broken, section })).rejects.toMatchObject({
      code: 'PROJECT_FILE_INVALID',
    });
  });

  it('approves a recipe as main would, declining one with a `decline` line', async () => {
    const { core } = open('deploy');
    await expect(core.deploy.start(production)).rejects.toMatchObject({
      code: 'DEPLOY_TARGET_INVALID',
      data: { reason: 'recipeNotApproved' },
    });
    await core.deploy.recipe.approve(production);
    expect((await core.deploy.targets.list({ projectId: SHOP }))[2]?.problem).toBeNull();
    // The teammate's abandoned lock is next in the way.
    await expect(core.deploy.start(production)).rejects.toMatchObject({
      code: 'DEPLOY_LOCKED',
      data: { reason: 'locked', by: 'sam', deployId: 'dep_seed_sam_5' },
    });

    const { section } = await core.deploy.recipe.get({ projectId: SHOP });
    const recipe = { ...section!.recipe, afterSwitch: ['php artisan queue:restart', 'decline'] };
    await core.deploy.recipe.save({ projectId: SHOP, section: { ...section!, recipe } });
    expect((await core.deploy.targets.list({ projectId: SHOP }))[1]?.problem).toBe('recipeNotApproved');
    await expect(core.deploy.recipe.approve(staging)).rejects.toMatchObject({ code: 'PROMPT_CANCELLED' });
    await expect(
      core.deploy.recipe.approve({ projectId: SHOP, environmentKey: 'local' }),
    ).rejects.toMatchObject({
      code: 'DEPLOY_TARGET_INVALID',
      data: { reason: 'noSettings' },
    });
  });

  it('fails at the last build line on mock/fail-build, removing the prepared release', async () => {
    const { core } = open('deploy');
    const before = await core.deploy.releases.list(staging);
    const { deployId } = await core.deploy.start({ ...staging, ref: 'mock/fail-build' });
    const run = await reach(core, deployId, 'failed');
    expect(run).toMatchObject({ failedStep: 'build:2', error: { code: 'TOOL_FAILED' }, live: false });
    expect(run.failedTail).toContain('npm ERR!');
    expect(run.steps.find((s) => s.id === 'build:2')).toMatchObject({ state: 'failed', exitCode: 1 });
    expect(run.steps.filter((s) => s.stage === 'activate').every((s) => s.state === 'skipped')).toBe(true);
    const after = await core.deploy.releases.list(staging);
    expect(after.releases).toEqual(before.releases);
    expect(after.history.items[0]).toMatchObject({ deployId, outcome: 'failed' });
    const [latest] = await core.notifications.list();
    expect(latest).toMatchObject({
      applet: 'deploy',
      level: 'error',
      title: "Deploy to shop · Staging failed at 'build 2'",
    });
  });

  it('asks at the typed rung when the migration preview fails on mock/fail-preview', async () => {
    const { core } = open('deploy');
    const { deployId } = await core.deploy.start({ ...staging, ref: 'mock/fail-preview' });
    const { plan, steps } = await reach(core, deployId, 'awaitingApproval');
    expect(plan?.migrations).toMatchObject({
      status: 'failed',
      pending: [],
      error: expect.any(String) as unknown,
    });
    expect(plan?.warnings).toContain('noMigrationPreview');
    expect(plan?.rung).toEqual({ rung: 'typed', source: 'default', team: null });
    expect(steps.find((s) => s.id === 'pretend')?.state).toBe('ok'); // the plan, not the step, reports it
    const { off, seen } = confirmAll(core);
    await core.deploy.approve({ deployId, planHash: plan!.hash });
    off();
    expect(seen).toMatchObject([{ kind: 'confirm', rung: 'typed', typed: { expected: 'staging' } }]);
    expect((await reach(core, deployId, 'succeeded')).failedStep).toBeNull();
  });

  it('switches back to the previous release when the health check fails', async () => {
    const { core } = open('deploy');
    const live = (await core.deploy.releases.list(staging)).current;
    const { deployId } = await core.deploy.start({ ...staging, ref: 'mock/fail-health' });
    const waiting = await reach(core, deployId, 'awaitingApproval');
    expect(waiting.plan?.warnings).toContain('notEnvironmentBranch');
    const { off } = confirmAll(core);
    await core.deploy.approve({ deployId, planHash: waiting.plan!.hash });
    off();
    const run = await reach(core, deployId, 'failed');
    expect(run).toMatchObject({ failedStep: 'health', revertedTo: live, live: false });
    expect((await core.deploy.releases.list(staging)).current).toBe(live);
    const { events } = await core.timeline.list({
      projectId: SHOP,
      filter: { applet: 'deploy', kind: 'deploy' },
    });
    expect(events[0]).toMatchObject({ targetRef: deployId, outcome: 'failed' });
  });

  it('plans a script deploy straight away, once its changed recipe is approved', async () => {
    const { core } = open('deploy');
    const { section } = await core.deploy.recipe.get({ projectId: SHOP });
    const recipe = {
      ...section!.recipe,
      strategy: 'script' as const,
      steps: ['git pull', 'php artisan migrate --force'],
    };
    await core.deploy.recipe.save({ projectId: SHOP, section: { ...section!, recipe } });
    await expect(core.deploy.start(staging)).rejects.toMatchObject({
      code: 'DEPLOY_TARGET_INVALID',
      data: { reason: 'recipeNotApproved' },
    });
    await core.deploy.recipe.approve(staging);
    const { deployId } = await core.deploy.start(staging);
    const run = await core.deploy.runs.get({ deployId });
    expect(run.state).toBe('awaitingApproval');
    expect(run.steps.map((s) => [s.id, s.stage])).toEqual([
      ['lock', 'script'],
      ['steps:1', 'script'],
      ['steps:2', 'script'],
      ['unlock', 'script'],
    ]);
    expect(run.plan).toMatchObject({ commit: null, releaseId: null, migrations: { status: 'notPreviewed' } });
    expect(run.plan?.warnings).toContain('noMigrationPreview');
    for (const refused of [
      () => core.deploy.rollback({ ...staging, releaseId: '20200101-000000-abcdef0' }),
      () => core.deploy.releases.list(staging),
    ])
      await expect(refused()).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        data: { reason: 'noReleases' },
      });
  });

  it('needs a refreshed plan after 15 minutes, and lets a prepared deploy’s lock go after 30', async () => {
    const clock = { at: Date.parse('2026-10-21T09:00:00Z') };
    const { core } = open('deploy', clock);
    const { deployId } = await core.deploy.start(staging);
    const { plan } = await reach(core, deployId, 'awaitingApproval');
    clock.at += 16 * 60_000;
    await expect(core.deploy.approve({ deployId, planHash: plan!.hash })).rejects.toMatchObject({
      code: 'PREVIEW_REQUIRED',
      data: { riskClass: 'deploy', target: 'shop-staging:/var/www/shop-staging', reason: 'expired' },
    });
    await expect(core.deploy.lock.break({ ...staging, deployId })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'lockNotBreakable' },
    });
    const refreshed = await core.deploy.refreshPlan({ deployId });
    expect(refreshed.createdAt).toBe(new Date(clock.at).toISOString());
    expect(refreshed.hash).not.toBe(plan!.hash);
    clock.at += 31 * 60_000;
    const { off } = confirmAll(core);
    await core.deploy.lock.break({ ...staging, deployId });
    off();
    expect((await core.deploy.runs.get({ deployId })).state).toBe('discarded');
    expect((await core.deploy.inspect(staging)).find((c) => c.id === 'lock')?.status).toBe('ok');
  });

  it('reports no Server id once the Server record is gone', async () => {
    const { core } = open('deploy');
    const { runs } = await core.deploy.runs.list({ projectId: SHOP, environmentKey: 'staging' });
    await core.projects.unlink({
      ...staging,
      applet: 'shared',
      kind: 'server',
      targetId: SAVED_SERVER_IDS.shopStaging,
    });
    await core.servers.remove({ id: SAVED_SERVER_IDS.shopStaging });
    expect((await core.deploy.runs.get({ deployId: runs[0]!.deployId })).serverId).toBeNull();
  });
});
