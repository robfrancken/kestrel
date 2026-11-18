import { describe, expect, it } from 'vitest';

import { CORE_EVENTS } from '#contracts/events';
import { CORE_METHODS } from '#contracts/methods';
import { secretKeyPaths, TIMELINE_DATA_MAX_BYTES } from '#contracts/index';
import { MAIN_METHODS } from '#contracts/main';
import {
  DEPLOY_EVENTS,
  DEPLOY_METHODS,
  DEPLOY_OUTPUT_EVENT_MAX_BYTES,
  DEPLOY_PENDING_MIGRATIONS_MAX,
  DEPLOY_PLAN_COMMITS_MAX,
  DEPLOY_REASONS,
  DEPLOY_TARGET_PROBLEMS,
  DeployLockedDataSchema,
  DeployRefusalDataSchema,
  DeployTargetInvalidDataSchema,
  DeployIdSchema,
  DeployPlanSchema,
  DeployRunSchema,
  DeployRunSummarySchema,
  DeployStepIdSchema,
  DeployTimelineDataSchema,
  type DeployRun,
  type DeployRunServer,
  type DeployTimelineData,
} from '../index';

// Deploy applet design §3.4 and §3.8–§3.9: method names, step ids, runs and timeline data.

const sha = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2';

// A run as Phase 1 stored it: Phase 2's fields parse with their defaults.
const run: Omit<DeployRun, 'servers' | 'serverCount' | 'partial'> = {
  deployId: 'd-1',
  projectId: 'p1',
  environmentKey: 'production',
  kind: 'deploy',
  strategy: 'releases',
  serverId: 's1',
  serverName: 'web-1',
  path: '/var/www/shop',
  branch: 'main',
  sha,
  commitSubject: 'Fix checkout',
  releaseId: '20261020-104212-a1b2c3d',
  state: 'failed',
  startedAt: '2026-10-20T10:42:12.000Z',
  finishedAt: '2026-10-20T10:43:00.000Z',
  failedStep: 'build:2',
  revertedTo: null,
  live: false,
  ref: 'main',
  previousReleaseId: null,
  approvalId: null,
  steps: [
    {
      id: 'lock',
      stage: 'prepare',
      command: null,
      state: 'ok',
      startedAt: null,
      durationMs: 12,
      exitCode: 0,
    },
    {
      id: 'build:2',
      stage: 'prepare',
      command: 'npm ci && npm run build',
      state: 'failed',
      startedAt: '2026-10-20T10:42:30.000Z',
      durationMs: 3000,
      exitCode: 1,
    },
  ],
  plan: null,
  failedTail: 'npm ERR! missing script: build',
  error: { code: 'TOOL_FAILED', message: 'Step build:2 exited with 1', retryable: false },
};

describe('deploy contracts', () => {
  it('names every method and event deploy.*, and the core implements them in Phase 1 (15.3), 2, 3 (15.18) or 4', () => {
    for (const [name, spec] of Object.entries(DEPLOY_METHODS)) {
      expect(name.startsWith('deploy.'), name).toBe(true);
      expect(
        [
          '15.3',
          '15.9',
          '15.10',
          '15.11',
          '15.12',
          '15.13',
          '15.14',
          '15.18',
          '15.22',
          '15.23',
          '15.24',
          '15.25',
          '15.26',
          '15.28',
        ],
        name,
      ).toContain(spec.impl);
      expect(CORE_METHODS).toHaveProperty([name]);
    }
    for (const name of Object.keys(DEPLOY_EVENTS)) expect(CORE_EVENTS).toHaveProperty([name]);
    expect(DEPLOY_EVENTS['deploy.run.changed'].routing).toBe('broadcast');
    expect(DEPLOY_EVENTS['deploy.run.output'].routing).toBe('origin');
  });

  it('takes the step ids of §3.4, numbering recipe lines from 1', () => {
    for (const id of [
      'lock',
      'fetch',
      'pretend',
      'switch',
      'build:1',
      'beforeSwitch:3',
      'afterSwitch:12',
      'steps:1',
      'upload',
    ])
      expect(DeployStepIdSchema.safeParse(id).success, id).toBe(true);
    for (const id of ['build:0', 'build', 'build:1:2', 'deploy', 'steps:1000', 'Lock'])
      expect(DeployStepIdSchema.safeParse(id).success, id).toBe(false);
  });

  it('keeps deploy ids to one path segment', () => {
    expect(DeployIdSchema.safeParse('0b5e0c7a-3f0e-4c47-9a8e-0f6a8f0b9c11').success).toBe(true);
    for (const id of ['', '../x', 'a/b', 'a b', '-rf', 'x'.repeat(65)])
      expect(DeployIdSchema.safeParse(id).success, id).toBe(false);
  });

  it('accepts a failed run, and bounds its tail', () => {
    expect(DeployRunSchema.parse(run)).toEqual({ ...run, serverCount: 1, partial: false, servers: [] });
    expect(DeployRunSchema.safeParse({ ...run, failedTail: 'é'.repeat(8193) }).success).toBe(false);
  });

  it('timeline data has no secret-looking key and fits the timeline', () => {
    const data: DeployTimelineData = {
      deployId: 'd-1',
      kind: 'deploy',
      strategy: 'releases',
      server: 'web-1',
      path: '/var/www/shop',
      branch: 'main',
      sha,
      releaseId: '20261020-104212-a1b2c3d',
      previousReleaseId: '20261019-090000-9f8e7d6',
      migrations: { count: 2, destructive: 1 },
      approvalId: 'a1',
      failedStep: null,
      revertedTo: null,
      durationMs: 72_000,
    };
    expect(DeployTimelineDataSchema.parse(data)).toEqual(data);
    expect(secretKeyPaths(data)).toEqual([]);
    expect(JSON.stringify(data).length).toBeLessThan(TIMELINE_DATA_MAX_BYTES);
  });

  it('approves only the plan the user saw: deploy.approve needs its hash', () => {
    const approve = DEPLOY_METHODS['deploy.approve'].params;
    const planHash = 'a'.repeat(64);
    expect(approve.safeParse({ deployId: 'd-1', planHash }).success).toBe(true);
    expect(approve.safeParse({ deployId: 'd-1' }).success).toBe(false);
    expect(approve.safeParse({ deployId: 'd-1', planHash: 'A'.repeat(64) }).success).toBe(false);
  });

  it('gives every refusal a reason, and words each data shape', () => {
    expect(new Set(DEPLOY_REASONS).size).toBe(DEPLOY_REASONS.length);
    for (const reason of DEPLOY_TARGET_PROBLEMS) {
      expect(DEPLOY_REASONS).toContain(reason);
      expect(DeployTargetInvalidDataSchema.parse({ reason })).toEqual({ reason });
    }
    expect(DEPLOY_TARGET_PROBLEMS).toContain('recipeNotApproved');
    expect(DeployTargetInvalidDataSchema.safeParse({ reason: 'notWaiting' }).success).toBe(false);
    expect(DeployRefusalDataSchema.safeParse({ reason: 'lockNotBreakable' }).success).toBe(true);
    expect(DeployRefusalDataSchema.safeParse({ reason: 'because' }).success).toBe(false);
    const owner = { deployId: 'd-2', by: 'Bo', state: 'prepared', since: '2026-10-20T10:00:00.000Z' };
    expect(DeployLockedDataSchema.safeParse({ ...owner, reason: 'locked' }).success).toBe(true);
    expect(DeployLockedDataSchema.safeParse(owner).success).toBe(false);
  });

  it('caps the output an event carries', () => {
    const output = DEPLOY_EVENTS['deploy.run.output'].payload;
    const event = { deployId: 'd-1', stepId: 'build:1', text: 'x'.repeat(DEPLOY_OUTPUT_EVENT_MAX_BYTES) };
    expect(output.safeParse(event).success).toBe(true);
    expect(output.safeParse({ ...event, text: `${event.text}x` }).success).toBe(false);
  });

  it('asks main about the recipe through main.confirmProgram, never the renderer', () => {
    expect(
      MAIN_METHODS['main.confirmProgram'].params.safeParse({
        windowId: null,
        use: 'deployRecipe',
        name: '',
        program: '/var/www/shop',
        args: [],
        recipe: {
          project: 'shop',
          environment: 'Production',
          server: 'web-1',
          repository: 'git@github.com:acme/shop.git',
          healthCheckUrl: null,
          commands: ['npm ci'],
        },
      }).success,
    ).toBe(true);
    expect(
      DEPLOY_METHODS['deploy.recipe.approve'].params.safeParse({
        projectId: 'p',
        environmentKey: 'production',
      }).success,
    ).toBe(true);
    expect(Object.keys(DEPLOY_METHODS).some((name) => name.startsWith('main.'))).toBe(false);
  });
  // Deploy Phase 2 plan §3.7 and §5.3: several Servers per environment.
  it('reads a Phase 1 run, summary and plan with the Phase 2 defaults', () => {
    const summary = DeployRunSummarySchema.parse(run);
    expect(summary).toMatchObject({ serverCount: 1, partial: false });
    const plan = DeployPlanSchema.parse({
      kind: 'deploy',
      ref: 'main',
      commit: null,
      commits: [],
      moreCommits: 0,
      previous: null,
      releaseId: null,
      migrations: { status: 'none', driver: null, pending: [], tableMissing: false, error: null },
      steps: [],
      warnings: ['gateNotMet'],
      serverReaches: [],
      rung: { rung: 'typed', source: 'gate', team: null },
      recipeChanged: null,
      hash: 'a'.repeat(64),
      createdAt: '2026-10-20T10:42:12.000Z',
      expiresAt: '2026-10-20T10:57:12.000Z',
    });
    expect(plan).toMatchObject({ servers: [], gates: [], upload: null });
  });

  it('carries each Server’s leg of a run, and each Server’s release in the plan', () => {
    const leg: DeployRunServer = {
      serverId: 's2',
      serverName: 'web-2',
      migrate: false,
      state: 'waiting',
      releaseId: '20261020-104212-a1b2c3d',
      previousReleaseId: null,
      sha,
      failedStep: null,
      revertedTo: null,
      live: false,
      steps: run.steps,
    };
    const fleet = {
      ...run,
      serverCount: 2,
      partial: true,
      servers: [{ ...leg, serverId: 's1', serverName: 'web-1', migrate: true }, leg],
    };
    expect(DeployRunSchema.parse(fleet)).toEqual(fleet);
    expect(DeployRunSchema.safeParse({ ...fleet, servers: [{ ...leg, state: 'paused' }] }).success).toBe(
      false,
    );
    expect(DeployRunSchema.safeParse({ ...fleet, servers: Array(17).fill(leg) }).success).toBe(false);
    const servers = [
      {
        serverId: 's1',
        serverName: 'web-1',
        releaseId: '20261020-104212-a1b2c3d',
        previous: null,
        migrate: true,
      },
    ];
    expect(DeployPlanSchema.shape.servers.safeParse(servers).success).toBe(true);
    expect(DeployPlanSchema.shape.upload.safeParse({ bytes: 1024 }).success).toBe(true);
  });

  it('rolls back to one release, undoes a deploy, or returns to one, and exactly one of those', () => {
    const rollback = DEPLOY_METHODS['deploy.rollback'].params;
    const environment = { projectId: 'p', environmentKey: 'production' };
    expect(rollback.safeParse({ ...environment, releaseId: '20261020-104212-a1b2c3d' }).success).toBe(true);
    expect(rollback.safeParse({ ...environment, undoDeployId: 'd-1' }).success).toBe(true);
    expect(rollback.safeParse({ ...environment, toDeployId: 'd-1' }).success).toBe(true);
    expect(rollback.safeParse(environment).success).toBe(false);
    expect(rollback.safeParse({ ...environment, undoDeployId: 'd-1', toDeployId: 'd-2' }).success).toBe(
      false,
    );
    expect(
      rollback.safeParse({ ...environment, releaseId: '20261020-104212-a1b2c3d', undoDeployId: 'd-1' })
        .success,
    ).toBe(false);
  });

  it('takes an override reason on approval, a Server on the reads, and lists recent runs', () => {
    const approve = DEPLOY_METHODS['deploy.approve'].params;
    const planHash = 'a'.repeat(64);
    expect(
      approve.safeParse({ deployId: 'd-1', planHash, overrideReason: 'Hotfix, QA on call' }).success,
    ).toBe(true);
    for (const overrideReason of ['', 'x'.repeat(501), 'a\nb'])
      expect(approve.safeParse({ deployId: 'd-1', planHash, overrideReason }).success, overrideReason).toBe(
        false,
      );
    const environment = { projectId: 'p', environmentKey: 'production', serverId: 's2' };
    for (const name of ['deploy.inspect', 'deploy.releases.list', 'deploy.pending'] as const)
      expect(DEPLOY_METHODS[name].params.safeParse(environment).success, name).toBe(true);
    expect(
      DEPLOY_METHODS['deploy.lock.break'].params.safeParse({ ...environment, deployId: 'd-1' }).success,
    ).toBe(true);
    expect(
      DEPLOY_METHODS['deploy.runs.log'].params.safeParse({ deployId: 'd-1', offset: 0, serverId: 's2' })
        .success,
    ).toBe(true);
    const recent = DEPLOY_METHODS['deploy.runs.recent'].params;
    expect(recent.parse({})).toEqual({ limit: 5 });
    expect(recent.safeParse({ limit: 21 }).success).toBe(false);
    expect(recent.safeParse({ limit: 0 }).success).toBe(false);
    const output = DEPLOY_EVENTS['deploy.run.output'].payload;
    expect(output.safeParse({ deployId: 'd-1', stepId: null, text: 'x', serverId: 's2' }).success).toBe(true);
    const step = DEPLOY_EVENTS['deploy.run.step'].payload;
    expect(step.safeParse({ deployId: 'd-1', step: run.steps[0], serverId: 's2' }).success).toBe(true);
  });

  it('lists the pending commits with their migrations, bounded as a plan', () => {
    const pending = DEPLOY_METHODS['deploy.pending'].result;
    const commit = {
      sha: 'b'.repeat(40),
      subject: 'Drop the legacy sessions table',
      author: 'Kim',
      at: '2026-11-13T00:00:00Z',
      migrations: [{ name: '2026_10_19_084200_drop_legacy_sessions_table', destructive: true }],
    };
    const listed = {
      branch: 'develop',
      status: 'listed',
      live: { releaseId: 'r-1', sha: 'a'.repeat(40) },
      commits: [commit],
      moreCommits: 0,
    };
    expect(pending.parse(listed)).toEqual(listed);
    expect(pending.safeParse({ ...listed, live: null, status: 'noBranch', commits: [] }).success).toBe(true);
    expect(pending.safeParse({ ...listed, status: 'behind' }).success).toBe(false);
    expect(
      pending.safeParse({ ...listed, commits: Array(DEPLOY_PLAN_COMMITS_MAX + 1).fill(commit) }).success,
    ).toBe(false);
    const many = Array(DEPLOY_PENDING_MIGRATIONS_MAX + 1).fill(commit.migrations[0]);
    expect(pending.safeParse({ ...listed, commits: [{ ...commit, migrations: many }] }).success).toBe(false);
  });

  it('records the Servers and the gates of a run in its timeline data', () => {
    const data = DeployTimelineDataSchema.parse({
      deployId: 'd-1',
      kind: 'deploy',
      strategy: 'releases',
      server: 'web-1',
      path: '/var/www/shop',
      branch: 'main',
      sha,
      releaseId: null,
      previousReleaseId: null,
      migrations: null,
      approvalId: null,
      failedStep: null,
      revertedTo: null,
      durationMs: null,
      servers: ['web-1', 'web-2'],
      gates: [{ gate: 'review', mode: 'required', state: 'pending', overridden: true, reason: 'Hotfix' }],
    });
    expect(secretKeyPaths(data)).toEqual([]);
    expect(data.gates?.[0]?.overridden).toBe(true);
  });

  it('shows main the processes and the upload folder of a recipe', () => {
    const confirm = MAIN_METHODS['main.confirmProgram'].params;
    const recipe = {
      project: 'shop',
      environment: 'Production',
      server: 'web-1, web-2',
      repository: null,
      healthCheckUrl: null,
      commands: [],
      processes: [
        { kind: 'worker', name: 'queue', command: 'php artisan queue:work', schedule: null },
        { kind: 'cron', name: 'schedule', command: 'php artisan schedule:run', schedule: '* * * * *' },
      ],
      uploadFrom: '/Users/me/Code/shop',
    };
    const params = {
      windowId: null,
      use: 'deployRecipe',
      name: '',
      program: '/var/www/shop',
      args: [],
      recipe,
    };
    expect(confirm.safeParse(params).success).toBe(true);
    // Processes alone, or an upload alone, are something to approve.
    expect(confirm.safeParse({ ...params, recipe: { ...recipe, uploadFrom: null } }).success).toBe(true);
    expect(confirm.safeParse({ ...params, recipe: { ...recipe, processes: [] } }).success).toBe(true);
    expect(
      confirm.safeParse({ ...params, recipe: { ...recipe, processes: [], uploadFrom: null } }).success,
    ).toBe(false);
    const process = recipe.processes[0]!;
    expect(
      confirm.safeParse({ ...params, recipe: { ...recipe, processes: Array(42).fill(process) } }).success,
    ).toBe(false);
    expect(
      confirm.safeParse({ ...params, recipe: { ...recipe, processes: [{ ...process, kind: 'daemon' }] } })
        .success,
    ).toBe(false);
  });
});
