import { describe, expect, it } from 'vitest';

import { CORE_EVENTS } from '#contracts/events';
import { CORE_METHODS } from '#contracts/methods';
import { secretKeyPaths, TIMELINE_DATA_MAX_BYTES } from '#contracts/index';
import { MAIN_METHODS } from '#contracts/main';
import {
  DEPLOY_EVENTS,
  DEPLOY_METHODS,
  DEPLOY_OUTPUT_EVENT_MAX_BYTES,
  DEPLOY_REASONS,
  DEPLOY_TARGET_PROBLEMS,
  DeployLockedDataSchema,
  DeployRefusalDataSchema,
  DeployTargetInvalidDataSchema,
  DeployIdSchema,
  DeployRunSchema,
  DeployStepIdSchema,
  DeployTimelineDataSchema,
  type DeployRun,
  type DeployTimelineData,
} from '../index';

// Deploy applet design §3.4 and §3.8–§3.9: method names, step ids, runs and timeline data.

const sha = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2';

const run: DeployRun = {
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
  it('names every method and event deploy.*, and the core implements them in WP 15.3', () => {
    for (const [name, spec] of Object.entries(DEPLOY_METHODS)) {
      expect(name.startsWith('deploy.'), name).toBe(true);
      expect(spec.impl, name).toBe('15.3');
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
    expect(DeployRunSchema.parse(run)).toEqual(run);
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
});
