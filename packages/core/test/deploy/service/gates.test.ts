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
  calls: [] as ReleaseGateRequest[],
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
          return gates.results === null ? real.check(req, signal) : Promise.resolve(gates.results);
        },
      };
    },
  };
});

const start = useDeployCore();

/** The registry answers for real, and nothing was asked yet. */
function core(): DeployTestCore {
  gates.results = null;
  gates.calls = [];
  return start();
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

/** The `gates` of the run's timeline entries (its finish, then its start). */
async function timelineGates(t: DeployTestCore, projectId: string, deployId: string) {
  const { events } = await t.client.timeline.list({ projectId, filter: { applet: 'deploy' } });
  return events
    .filter((e) => e.targetRef === deployId)
    .map((e) => DeployTimelineDataSchema.parse(e.data).gates);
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

describe('the review gate on several Servers', () => {
  it('checks once per plan and once at approval, for the one SHA every Server deploys', async () => {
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
    expect(gates.calls).toEqual([{ projectId, environmentKey: 'staging', ref: { sha: run.sha } }]);
    t.answer(true);
    await t.client.deploy.approve({ deployId, planHash: run.plan!.hash });
    expect(gates.calls).toHaveLength(2);
    expect(gates.calls[1]).toEqual(gates.calls[0]);
  });
});
