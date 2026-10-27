import {
  DeployTimelineDataSchema,
  type DeployRun,
  type ReleaseGateRequest,
  type ReleaseGateResult,
} from '@suite/contracts';
import { describe, expect, it, vi } from 'vitest';

import { SECTION, serverDraft, useDeployCore, type DeployTestCore } from './core';

// The review gate, deploy's side (deploy design §3.6, deploy Phase 2 plan §3.10, WP 15.8), through the core and the
// fake deploy server. The plan asks the release gates about the one commit it ships and shows their rows; approval
// asks again. A gate only raises the rung: a `required` gate that isn't approved, unknown or unreachable included,
// asks at `typed` with a reason the timeline records, and is never skipped. Unless a test sets the results, the real
// registry answers, with `review`'s provider, which can't reach GitHub without a sign-in.

const gates = vi.hoisted(() => ({
  results: null as ReleaseGateResult[] | null,
  /** Answers for the next calls, in order, before `results`. */
  queue: [] as ReleaseGateResult[][],
  calls: [] as ReleaseGateRequest[],
  signals: [] as AbortSignal[],
  /** The next check answers only once its signal aborts. */
  hold: false,
}));

vi.mock('#core/gates', async (importOriginal) => {
  const actual = await importOriginal<typeof import('#core/gates')>();
  return {
    ...actual,
    releaseGates: (services: Parameters<typeof actual.releaseGates>[0]) => {
      const real = actual.releaseGates(services);
      return {
        check: (req: ReleaseGateRequest, signal: AbortSignal) => {
          gates.calls.push(req);
          gates.signals.push(signal);
          if (gates.hold)
            return new Promise<ReleaseGateResult[]>((resolve) =>
              signal.addEventListener('abort', () => resolve([]), { once: true }),
            );
          const next = gates.queue.shift() ?? gates.results;
          return next === null ? real.check(req, signal) : Promise.resolve(next);
        },
      };
    },
  };
});

const start = useDeployCore();

/** The registry answers for real, and nothing was asked yet. */
function core(options?: Parameters<typeof start>[0]): DeployTestCore {
  gates.results = null;
  gates.queue = [];
  gates.calls = [];
  gates.signals = [];
  gates.hold = false;
  return start(options);
}

const result = (patch: Partial<ReleaseGateResult> = {}): ReleaseGateResult => ({
  gate: 'review',
  mode: 'required',
  state: 'approved',
  summary: 'QA: approved by @ana on eeeeeee (#128, base main), 2 h ago',
  link: null,
  data: {},
  ...patch,
});

/** A Project whose `review.gates` makes staging's (and dev's) gate `mode`, with the recipe approved. */
async function gated(t: DeployTestCore, mode: 'required' | 'advisory' | null = 'required') {
  // The repository the recipe deploys from, so review reads the same one (and has no account for it).
  const review = {
    review: { repository: 'example/app', ...(mode === null ? {} : { gates: { staging: mode, dev: mode } }) },
  };
  const ids = await t.project({ deploy: SECTION, ...review });
  for (const environmentKey of ['dev', 'staging'])
    await t.client.deploy.recipe.approve({ projectId: ids.projectId, environmentKey });
  return {
    ...ids,
    dev: { projectId: ids.projectId, environmentKey: 'dev' },
    staging: { projectId: ids.projectId, environmentKey: 'staging' },
  };
}

const lastPrompt = (t: DeployTestCore) => {
  const prompt = t.prompts.at(-1);
  return prompt?.kind === 'confirm' ? prompt : null;
};

/** The run's timeline entries (its finish, then its start). */
async function entries(t: DeployTestCore, projectId: string, deployId: string) {
  const { events } = await t.client.timeline.list({ projectId, filter: { applet: 'deploy' } });
  return events.filter((e) => e.targetRef === deployId);
}

/** The `gates` of the run's timeline entries (its finish, then its start). */
async function timelineGates(t: DeployTestCore, projectId: string, deployId: string) {
  return (await entries(t, projectId, deployId)).map((e) => DeployTimelineDataSchema.parse(e.data).gates);
}

describe('the review gate in a deploy', () => {
  it("raises the rung for a required gate that can't reach GitHub, asks why, and records the reason", async () => {
    const t = core();
    const { projectId, staging } = await gated(t);
    const { deployId } = await t.client.deploy.start(staging);
    const run = await t.reach(deployId, 'awaitingApproval');
    const plan = run.plan!;
    expect(plan.gates).toEqual([
      expect.objectContaining({
        gate: 'review',
        mode: 'required',
        state: 'unknown',
        summary: 'QA: not signed in to github.com',
        data: expect.objectContaining({ reason: 'notSignedIn', sha: run.sha }) as object,
      }),
    ]);
    expect(plan.warnings).toContain('gateNotMet');
    // Staging asks to confirm; the unmet gate raises it to typed, and says so.
    expect(plan.rung).toEqual({ rung: 'typed', source: 'gate', team: null });

    t.answer(true);
    const asked = t.prompts.length;
    await expect(t.client.deploy.approve({ deployId, planHash: plan.hash })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'overrideReasonRequired' },
    });
    // Refused before any prompt, and the run still waits.
    expect(t.prompts).toHaveLength(asked);
    expect((await t.client.deploy.runs.get({ deployId })).state).toBe('awaitingApproval');

    const reason = 'Hotfix for the checkout outage; QA signs off after';
    await t.client.deploy.approve({ deployId, planHash: plan.hash, overrideReason: reason });
    expect(lastPrompt(t)).toMatchObject({
      rung: 'typed',
      rungSource: 'gate',
      typed: { expected: 'staging' },
    });
    expect((lastPrompt(t)?.summary ?? '').split('\n').slice(1)).toEqual([
      'Release gate not met (required): QA: not signed in to github.com',
      `Override: ${reason}`,
    ]);
    await t.reach(deployId, 'succeeded');
    const recorded = { gate: 'review', mode: 'required', state: 'unknown', overridden: true, reason };
    expect(await timelineGates(t, projectId, deployId)).toEqual([[recorded], [recorded]]);
  });

  it.each([
    ['unreachable', 'QA: github.com could not be reached'],
    ['rateLimited', 'QA: the rate limit of github.com is used up'],
    ['timeout', 'review: no answer in 10 s'],
  ])('never lowers the rung or skips the gate when it is unknown (%s)', async (reason, summary) => {
    const t = core();
    gates.results = [result({ state: 'unknown', summary, data: { reason } })];
    const { dev } = await gated(t);
    // Dev deploys without asking (allow); an unmet required gate stops that and asks at typed.
    const { deployId } = await t.client.deploy.start(dev);
    const plan = (await t.reach(deployId, 'awaitingApproval')).plan!;
    expect(plan.rung).toEqual({ rung: 'typed', source: 'gate', team: null });
    await expect(t.client.deploy.approve({ deployId, planHash: plan.hash })).rejects.toMatchObject({
      data: { reason: 'overrideReasonRequired' },
    });
    t.answer(true);
    await t.client.deploy.approve({ deployId, planHash: plan.hash, overrideReason: 'Release window' });
    expect(lastPrompt(t)).toMatchObject({ rung: 'typed', rungSource: 'gate' });
  });

  it('asks nothing more for an approved required gate, and shows its line', async () => {
    const t = core();
    gates.results = [result()];
    const { projectId, staging } = await gated(t);
    const { deployId } = await t.client.deploy.start(staging);
    const plan = (await t.reach(deployId, 'awaitingApproval')).plan!;
    expect(plan.rung).toEqual({ rung: 'confirm', source: 'default', team: null });
    expect(plan.warnings).not.toContain('gateNotMet');
    t.answer(true);
    await t.client.deploy.approve({ deployId, planHash: plan.hash });
    expect(lastPrompt(t)).toMatchObject({ rung: 'confirm', rungSource: 'default' });
    expect((lastPrompt(t)?.summary ?? '').split('\n').slice(1)).toEqual([
      'Release gate: QA: approved by @ana on eeeeeee (#128, base main), 2 h ago',
    ]);
    await t.reach(deployId, 'succeeded');
    const kept = { gate: 'review', mode: 'required', state: 'approved', overridden: false, reason: null };
    expect(await timelineGates(t, projectId, deployId)).toEqual([[kept], [kept]]);
  });

  it('only informs for an advisory gate, met or not, and an allow rung goes ahead by itself', async () => {
    const t = core();
    gates.results = [
      result({ mode: 'advisory', state: 'unknown', summary: 'QA: not signed in to github.com' }),
    ];
    const { dev, projectId } = await gated(t, 'advisory');
    const { deployId } = await t.client.deploy.start(dev);
    const run = await t.reach(deployId, 'succeeded');
    expect(run.plan).toMatchObject({ rung: { rung: 'allow', source: 'default' } });
    expect(run.plan?.warnings).not.toContain('gateNotMet');
    const informed = { gate: 'review', mode: 'advisory', state: 'unknown', overridden: false, reason: null };
    expect(await timelineGates(t, projectId, deployId)).toEqual([[informed], [informed]]);
  });

  it('asks again at approval: a gate that is no longer met needs a reason then', async () => {
    const t = core();
    gates.results = [result()];
    const { staging } = await gated(t);
    const { deployId } = await t.client.deploy.start(staging);
    const plan = (await t.reach(deployId, 'awaitingApproval')).plan!;
    gates.results = [result({ state: 'stale', summary: 'QA: #128 has new commits since @ana’s approval' })];
    await expect(t.client.deploy.approve({ deployId, planHash: plan.hash })).rejects.toMatchObject({
      data: { reason: 'overrideReasonRequired' },
    });
    t.answer(true);
    await t.client.deploy.approve({ deployId, planHash: plan.hash, overrideReason: 'Signed off in person' });
    expect(lastPrompt(t)).toMatchObject({ rung: 'typed', rungSource: 'gate' });
    const run = await t.client.deploy.runs.get({ deployId });
    expect(run.plan?.gates.map((g) => g.state)).toEqual(['stale']);
    expect(run.plan?.warnings).toContain('gateNotMet');
    // The plan and the timeline say what the decision went on: typed, raised by the gate (review of #309).
    expect(run.plan?.rung).toEqual({ rung: 'typed', source: 'gate', team: null });
    await t.reach(deployId, 'succeeded');
    const recorded = await entries(t, staging.projectId, deployId);
    expect(recorded.map((e) => [e.rung, e.rungSource])).toEqual([
      ['typed', 'gate'],
      ['typed', 'gate'],
    ]);
  });

  it('asks nothing of a Project without review gates', async () => {
    const t = core();
    const { staging, projectId } = await gated(t, null);
    const { deployId } = await t.client.deploy.start(staging);
    const plan = (await t.reach(deployId, 'awaitingApproval')).plan!;
    // review's default for a staging environment is off: no result, no change.
    expect(plan.gates).toEqual([]);
    expect(plan.rung).toEqual({ rung: 'confirm', source: 'default', team: null });
    t.answer(true);
    await t.client.deploy.approve({ deployId, planHash: plan.hash });
    await t.reach(deployId, 'succeeded');
    expect(await timelineGates(t, projectId, deployId)).toEqual([undefined, undefined]);
  });
});

describe('review of #309', () => {
  it('refuses a blank reason, and records the reason trimmed', async () => {
    const t = core();
    gates.results = [result({ state: 'unknown', summary: 'QA: not signed in to github.com' })];
    const { projectId, staging } = await gated(t);
    const { deployId } = await t.client.deploy.start(staging);
    const plan = (await t.reach(deployId, 'awaitingApproval')).plan!;
    t.answer(true);
    await expect(
      t.client.deploy.approve({ deployId, planHash: plan.hash, overrideReason: '   ' }),
    ).rejects.toMatchObject({ data: { reason: 'overrideReasonRequired' } });
    await t.client.deploy.approve({ deployId, planHash: plan.hash, overrideReason: '  Hotfix  ' });
    expect((lastPrompt(t)?.summary ?? '').split('\n').at(-1)).toBe('Override: Hotfix');
    await t.reach(deployId, 'succeeded');
    expect((await timelineGates(t, projectId, deployId))[0]).toEqual([
      expect.objectContaining({ overridden: true, reason: 'Hotfix' }),
    ]);
  });

  it('checks again once the dialog closes: a sign-off withdrawn meanwhile needs a reason', async () => {
    const t = core();
    gates.results = [result()];
    const { staging } = await gated(t);
    const { deployId } = await t.client.deploy.start(staging);
    const plan = (await t.reach(deployId, 'awaitingApproval')).plan!;
    // Approved before the prompt, withdrawn by the time it is answered.
    gates.queue = [[result()], [result({ state: 'changesRequested', summary: 'QA: changes requested' })]];
    t.answer(true);
    await expect(t.client.deploy.approve({ deployId, planHash: plan.hash })).rejects.toMatchObject({
      data: { reason: 'overrideReasonRequired' },
    });
    const run = await t.client.deploy.runs.get({ deployId });
    expect(run.state).toBe('awaitingApproval');
    expect(run.plan?.rung).toEqual({ rung: 'typed', source: 'gate', team: null });
    expect(run.plan?.warnings).toContain('gateNotMet');
  });

  it("passes the run's abort signal to the plan's check, so a cancel stops it", async () => {
    const t = core();
    gates.hold = true;
    const { staging } = await gated(t);
    const { deployId } = await t.client.deploy.start(staging);
    for (let n = 0; gates.signals.length === 0; n++) {
      if (n > 1000) throw new Error('The plan never asked the gates');
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const [signal] = gates.signals;
    expect(signal?.aborted).toBe(false);
    await t.client.deploy.cancel({ deployId });
    expect(signal?.aborted).toBe(true);
    // The prepared release goes, as for a cancel of a waiting plan.
    expect(await t.reach(deployId, 'discarded')).toMatchObject({ approvalId: null, live: false });
  });

  it('keeps the gates through a restart, so the finish entry still records the override', async () => {
    const first = core({ stepMs: 40 });
    gates.results = [result({ state: 'unknown', summary: 'QA: not signed in to github.com' })];
    const { projectId, staging } = await gated(first);
    const { deployId } = await first.client.deploy.start(staging);
    const plan = (await first.reach(deployId, 'awaitingApproval', 10_000)).plan!;
    first.answer(true);
    await first.client.deploy.approve({ deployId, planHash: plan.hash, overrideReason: 'Release window' });
    const t = first.restart();
    await t.reach(deployId, 'succeeded', 10_000);
    const recorded = {
      gate: 'review',
      mode: 'required',
      state: 'unknown',
      overridden: true,
      reason: 'Release window',
    };
    expect(await timelineGates(t, projectId, deployId)).toEqual([[recorded], [recorded]]);
  });
});

describe('the review gate on a rollback', () => {
  /** Two deploys to dev, so there is a kept release to go back to. */
  async function twoDeploys(t: DeployTestCore) {
    gates.results = [result()];
    const { dev, serverId } = await gated(t);
    for (let n = 0; n < 2; n++) await t.reach((await t.client.deploy.start(dev)).deployId, 'succeeded');
    const { releases } = await t.client.deploy.releases.list(dev);
    return { dev, serverId, back: releases.items[1]! };
  }

  it('tells the gates the commit live on the environment, or that a first deploy can’t say (review Phase 3 plan §3.4)', async () => {
    const t = core();
    await twoDeploys(t);
    // The first deploy had no history to read; the second was told what the first made live.
    const deploys = gates.calls.filter((call) => call.environmentKey === 'dev');
    const first = deploys[0]!;
    expect(first).toMatchObject({ since: null });
    expect(deploys.at(-1)).toMatchObject({ since: { sha: (first.ref as { sha: string }).sha } });
  });

  it('asks nothing of a rollback to a release that was live before', async () => {
    const t = core();
    const { dev, back } = await twoDeploys(t);
    const asked = gates.calls.length;
    gates.results = [result({ state: 'unknown' })];
    const { deployId } = await t.client.deploy.rollback({ ...dev, releaseId: back.releaseId });
    const run = await t.reach(deployId, 'succeeded');
    expect(run.plan?.gates).toEqual([]);
    expect(gates.calls).toHaveLength(asked);
  });

  it('gates a rollback to a release that was never live, by its SHA', async () => {
    const t = core();
    const { dev, serverId, back } = await twoDeploys(t);
    // No run that made it live succeeded, as for a release whose deploy failed its health check.
    const folder = t.server.folder(serverId, SECTION.environments['dev']!.path);
    folder.history = folder.history.filter((entry) => entry.releaseId !== back.releaseId);
    gates.results = [result({ state: 'unknown', summary: 'QA: not signed in to github.com' })];
    const { deployId } = await t.client.deploy.rollback({ ...dev, releaseId: back.releaseId });
    const run = await t.reach(deployId, 'awaitingApproval');
    expect(gates.calls.at(-1)).toEqual({
      projectId: dev.projectId,
      environmentKey: 'dev',
      ref: { sha: back.sha },
    });
    expect(run.plan?.rung).toEqual({ rung: 'typed', source: 'gate', team: null });
    await expect(t.client.deploy.approve({ deployId, planHash: run.plan!.hash })).rejects.toMatchObject({
      data: { reason: 'overrideReasonRequired' },
    });
  });
});

describe('the review gate on several Servers', () => {
  it('checks once per plan, and before and after the prompt, for the one SHA every Server deploys', async () => {
    const t = core();
    gates.results = [result()];
    const { projectId, serverId } = await t.project({
      deploy: SECTION,
      review: { gates: { staging: 'required' } },
    });
    const { id: secondId } = await t.client.servers.create({
      draft: serverDraft({ name: 'web-2', host: 'web-2.example.com' }),
    });
    await t.client.projects.link({
      projectId,
      environmentKey: 'staging',
      applet: 'shared',
      kind: 'server',
      targetId: secondId,
    });
    const settings = SECTION.environments['staging']!;
    await t.client.deploy.recipe.save({
      projectId,
      section: {
        ...SECTION,
        environments: {
          ...SECTION.environments,
          staging: {
            ...settings,
            servers: [{ host: 'web-1.example.com', migrate: true }, { host: 'web-2.example.com' }],
          },
        },
      },
    });
    const env = { projectId, environmentKey: 'staging' };
    await t.client.deploy.recipe.approve(env);
    const { deployId } = await t.client.deploy.start(env);
    const run: DeployRun = await t.reach(deployId, 'awaitingApproval');
    expect(run.serverCount).toBe(2);
    expect(run.serverId).toBe(serverId);
    expect(gates.calls).toEqual([
      { projectId, environmentKey: 'staging', ref: { sha: run.sha }, since: null },
    ]);
    t.answer(true);
    await t.client.deploy.approve({ deployId, planHash: run.plan!.hash });
    expect(gates.calls).toHaveLength(3);
    expect(new Set(gates.calls.map((call) => JSON.stringify(call))).size).toBe(1);
    await t.reach(deployId, 'succeeded');

    // Both Servers now say what is live; once their histories disagree, the gates are told it isn't known.
    const again = async () => {
      gates.calls = [];
      const next = await t.client.deploy.start(env);
      await t.reach(next.deployId, 'awaitingApproval');
      await t.client.deploy.cancel({ deployId: next.deployId });
      return gates.calls[0];
    };
    expect(await again()).toMatchObject({ since: { sha: run.sha } });
    const folder = t.server.folder(secondId, settings.path);
    folder.history = folder.history.map((entry) => ({ ...entry, sha: 'f'.repeat(40) }));
    expect(await again()).toMatchObject({ since: null });
  });
});
