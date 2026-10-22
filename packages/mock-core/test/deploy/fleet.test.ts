import type { CoreEvents, DeployRunState, PromptRequest } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import { afterEach, describe, expect, it } from 'vitest';

import { PROJECT_IDS, SAVED_SERVER_IDS } from '#mock-core/testing';
import { setup } from '../helpers';

// Deploy Phase 2 plan §3.7 in the mock: the deploy scenario's `fleet` environment, linked to web-1 and web-2 (web-1
// migrates), prepared together, approved once and switched together, with Roll back all.

const SHOP = PROJECT_IDS.shop;
const fleet = { projectId: SHOP, environmentKey: 'fleet' };
const staging = { projectId: SHOP, environmentKey: 'staging' };

let teardown: (() => void) | null = null;
afterEach(() => teardown?.());

function open() {
  const opened = setup({ scenario: 'deploy' });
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

/** Confirms every prompt, typing what a typed one expects. */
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

/** Deploys the fleet to `state`, approving it. */
async function deployFleet(core: CoreClient, ref?: string, state: DeployRunState = 'succeeded') {
  const { deployId } = await core.deploy.start({ ...fleet, ...(ref ? { ref } : {}) });
  const waiting = await reach(core, deployId, 'awaitingApproval');
  const { off } = confirmAll(core);
  await core.deploy.approve({ deployId, planHash: waiting.plan!.hash });
  const run = await reach(core, deployId, state);
  off();
  return { waiting, run };
}

describe('an environment with several Servers', () => {
  it('lists every linked Server, the migrate one first, with the team floor’s rung', async () => {
    const { core } = open();
    const target = (await core.deploy.targets.list({ projectId: SHOP })).find(
      (t) => t.environmentKey === 'fleet',
    );
    expect(target).toMatchObject({
      problem: null,
      server: { id: SAVED_SERVER_IDS.web1, name: 'web-1' },
      rung: { rung: 'typed', source: 'team' },
    });
    expect(target?.servers.map((s) => [s.name, s.host, s.migrate])).toEqual([
      ['web-1', 'web-1.shop.example.com', true],
      ['web-2', 'web-2.shop.example.com', false],
    ]);
    const one = (await core.deploy.targets.list({ projectId: SHOP })).find(
      (t) => t.environmentKey === 'staging',
    );
    expect(one?.servers).toEqual([
      {
        id: SAVED_SERVER_IDS.shopStaging,
        name: 'shop-staging',
        host: 'staging.shop.example.com',
        migrate: true,
      },
    ]);
  });

  it('refuses a fleet whose servers list and links disagree', async () => {
    const { core } = open();
    const { section } = await core.deploy.recipe.get({ projectId: SHOP });
    const settings = section!.environments['fleet']!;
    const save = (servers: { host: string; migrate?: boolean }[]) =>
      core.deploy.recipe.save({
        projectId: SHOP,
        section: { ...section!, environments: { ...section!.environments, fleet: { ...settings, servers } } },
      });
    const problem = async () =>
      (await core.deploy.targets.list({ projectId: SHOP })).find((t) => t.environmentKey === 'fleet')
        ?.problem;
    await save([
      { host: 'WEB-1.shop.example.com' },
      { host: 'web-2.shop.example.com' },
      { host: 'web-3.shop.example.com' },
    ]);
    expect(await problem()).toBe('serverMissing');
    await save([{ host: 'web-1.shop.example.com' }]);
    expect(await problem()).toBe('serverNotListed');
    await expect(core.deploy.start(fleet)).rejects.toMatchObject({
      code: 'DEPLOY_TARGET_INVALID',
      data: { reason: 'serverNotListed' },
    });
    // The list's migrate Server comes first, matched ignoring case.
    await save([{ host: 'web-1.shop.example.com' }, { host: 'Web-2.Shop.Example.com', migrate: true }]);
    const target = (await core.deploy.targets.list({ projectId: SHOP })).find(
      (t) => t.environmentKey === 'fleet',
    );
    expect(target?.servers.map((s) => [s.name, s.migrate])).toEqual([
      ['web-2', true],
      ['web-1', false],
    ]);
  });

  it('prepares on every Server, plans once, asks once, and switches every Server', async () => {
    const { core } = open();
    const steps: CoreEvents['deploy.run.step'][] = [];
    core.on('deploy.run.step', (event) => steps.push(event));
    const { waiting, run } = await deployFleet(core);
    expect(waiting.servers.map((s) => [s.serverName, s.state, s.migrate])).toEqual([
      ['web-1', 'prepared', true],
      ['web-2', 'prepared', false],
    ]);
    expect(waiting.plan?.servers.map((s) => [s.serverName, s.migrate])).toEqual([
      ['web-1', true],
      ['web-2', false],
    ]);
    expect(waiting.plan?.rung).toMatchObject({ rung: 'typed', source: 'team' });
    expect(waiting).toMatchObject({ serverCount: 2, partial: false, serverId: SAVED_SERVER_IDS.web1 });
    expect(run.servers.map((s) => [s.serverName, s.state, s.live])).toEqual([
      ['web-1', 'succeeded', true],
      ['web-2', 'succeeded', true],
    ]);
    // web-2's steps arrive named by its Server; the migrate Server's need no name.
    expect(steps.some((e) => e.serverId === SAVED_SERVER_IDS.web2 && e.step.id === 'switch')).toBe(true);
    expect(steps.some((e) => e.serverId === SAVED_SERVER_IDS.web2 && e.step.id === 'migrate')).toBe(false);
    for (const serverId of [SAVED_SERVER_IDS.web1, SAVED_SERVER_IDS.web2])
      expect((await core.deploy.releases.list({ ...fleet, serverId })).current).toBe(
        run.servers[0]!.releaseId,
      );
  });

  it('leaves the others live when one Server fails after its switch, then rolls back all', async () => {
    const { core } = open();
    const first = await deployFleet(core);
    const { run } = await deployFleet(core, 'mock/fail-health', 'failed');
    expect(run).toMatchObject({ partial: true, failedStep: 'health', live: true });
    expect(run.servers.map((s) => [s.serverName, s.state])).toEqual([
      ['web-1', 'succeeded'],
      ['web-2', 'reverted'],
    ]);
    const { off } = confirmAll(core);
    const back = await core.deploy.rollback({ ...fleet, undoDeployId: run.deployId });
    const rolled = await reach(core, back.deployId, 'awaitingApproval');
    expect(rolled.plan?.servers.map((s) => s.releaseId)).toEqual([
      first.run.servers[0]!.releaseId,
      first.run.servers[1]!.releaseId,
    ]);
    await core.deploy.approve({ deployId: back.deployId, planHash: rolled.plan!.hash });
    await reach(core, back.deployId, 'succeeded');
    off();
    for (const serverId of [SAVED_SERVER_IDS.web1, SAVED_SERVER_IDS.web2])
      expect((await core.deploy.releases.list({ ...fleet, serverId })).current).toBe(
        first.run.servers[0]!.releaseId,
      );
  });

  it('returns every Server to a deploy’s releases, and refuses runs of other environments', async () => {
    const { core } = open();
    const first = await deployFleet(core);
    await deployFleet(core);
    const { off } = confirmAll(core);
    const back = await core.deploy.rollback({ ...fleet, toDeployId: first.run.deployId });
    const rolled = await reach(core, back.deployId, 'awaitingApproval');
    expect(rolled).toMatchObject({ kind: 'rollback', releaseId: first.run.releaseId });
    await core.deploy.cancel({ deployId: back.deployId });
    off();
    const { runs } = await core.deploy.runs.list({ projectId: SHOP, environmentKey: 'staging' });
    await expect(core.deploy.rollback({ ...fleet, undoDeployId: runs[0]!.deployId })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(core.deploy.rollback({ ...fleet, toDeployId: 'no-such-deploy' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('reads one Server of the environment by id, and refuses a Server that isn’t linked', async () => {
    const { core } = open();
    const checks = await core.deploy.inspect({ ...fleet, serverId: SAVED_SERVER_IDS.web2 });
    expect(checks.find((c) => c.id === 'ssh')?.detail).toContain('web-2.shop.example.com');
    for (const call of [
      () => core.deploy.inspect({ ...staging, serverId: SAVED_SERVER_IDS.web2 }),
      () => core.deploy.releases.list({ ...fleet, serverId: SAVED_SERVER_IDS.shopStaging }),
    ])
      await expect(call()).rejects.toMatchObject({ code: 'NOT_FOUND', data: { reason: 'notLinked' } });
  });

  it('lists the newest runs across Projects for Home', async () => {
    const { core } = open();
    const { run } = await deployFleet(core);
    const { runs } = await core.deploy.runs.recent({ limit: 2 });
    expect(runs.map((r) => r.deployId)).toEqual([run.deployId, 'dep_seed_staging_2']);
    expect(runs[0]).toMatchObject({ serverCount: 2, environmentKey: 'fleet' });
    expect((await core.deploy.runs.recent({})).runs.length).toBeLessThanOrEqual(5);
  });
});
