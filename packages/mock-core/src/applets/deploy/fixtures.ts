import type { DeployCommit, DeployPlanStep, DeployRelease, DeployStep } from '@suite/contracts';

import { PROJECT_IDS } from '#mock-core/fixtures/projects';
import type { MockState } from '#mock-core/runtime/state';
import {
  branchCommits,
  CANNED_MIGRATIONS,
  commandOutput,
  DEPLOY_USER,
  FAILED_BUILD_TAIL,
  TEAMMATE,
} from './canned';
import { activateSteps, pendingStep, prepareSteps, releaseIdFor } from './plan';
import { timelineEntry } from './records';
import { addRun } from './queries';
import { newRecord, newRun } from './runs';
import { deployFolder, type FakeDeployFolder } from './store';
import { rememberApproval, usableTarget, type UsableTarget } from './target';

// The `deploy` scenario (deploy applet design §2.1): shop's staging Server (shop-staging) holds three releases, the
// team's history and two runs of this machine's, one live and one that failed at its second build line; production
// (shop-prod) holds two releases and a teammate's abandoned lock. Staging's recipe is approved, production's isn't.
// Seeded on every load, like the code applet's runs.

const MINUTE = 60_000;

/** How long each kind of step took, for the seeded runs. */
const DURATIONS: Readonly<Record<string, number>> = {
  lock: 300,
  fetch: 2100,
  checkout: 900,
  shared: 120,
  build: 14_200,
  pretend: 1600,
  migrate: 2300,
  beforeSwitch: 1900,
  switch: 80,
  afterSwitch: 400,
  health: 600,
  prune: 350,
  unlock: 90,
};

/** Steps that ran one after another from `startMs`, up to the one that failed; their log. */
function ranSteps(planned: DeployPlanStep[], startMs: number, failAt: string | null) {
  let at = startMs;
  let failed = false;
  let log = '';
  const steps = planned.map((step): DeployStep => {
    if (failed) return { ...pendingStep(step), state: 'skipped' };
    const durationMs = DURATIONS[step.id.split(':')[0] ?? ''] ?? 1000;
    const startedAt = new Date(at).toISOString();
    at += durationMs;
    failed = step.id === failAt;
    log += step.command === null ? `${step.id}\n` : `$ ${step.command}\n${commandOutput(step.command)}`;
    if (failed) log += FAILED_BUILD_TAIL;
    return { ...step, state: failed ? 'failed' : 'ok', startedAt, durationMs, exitCode: failed ? 1 : 0 };
  });
  return { steps, log, finishedAt: new Date(at).toISOString() };
}

function release(
  folder: FakeDeployFolder,
  at: number,
  commit: DeployCommit,
  fields: Pick<DeployRelease, 'by' | 'deployId' | 'branch' | 'migrationsRan'>,
): DeployRelease {
  const created: DeployRelease = {
    releaseId: releaseIdFor(folder, at, commit.sha),
    sha: commit.sha,
    preparedAt: new Date(at).toISOString(),
    activatedAt: new Date(at + 2 * MINUTE).toISOString(),
    current: false,
    ...fields,
  };
  folder.releases.push(created);
  folder.history.push({
    deployId: fields.deployId ?? '',
    kind: 'deploy',
    releaseId: created.releaseId,
    sha: commit.sha,
    branch: fields.branch,
    by: fields.by ?? TEAMMATE,
    startedAt: created.preparedAt ?? '',
    finishedAt: created.activatedAt ?? '',
    outcome: 'succeeded',
  });
  return created;
}

/** Releases newest first, the newest live; history newest first. */
function settle(folder: FakeDeployFolder): void {
  folder.releases.sort((a, b) => b.releaseId.localeCompare(a.releaseId));
  folder.history.sort((a, b) => b.finishedAt.localeCompare(a.finishedAt));
  folder.releases[0]!.current = true;
  folder.env = true;
  folder.ranMigrations.add(CANNED_MIGRATIONS[0]!.name);
}

/** This machine's two staging runs, the live one with its timeline entry. */
function seedRuns(mock: MockState, target: UsableTarget, folder: FakeDeployFolder, now: number): void {
  const develop = branchCommits('develop', now);
  const [live, before] = folder.releases;
  const planned = [...prepareSteps(target.recipe), ...activateSteps(target.recipe)];
  const shipped = ranSteps(planned, Date.parse(live!.preparedAt!), null);
  const ok = newRun(
    target,
    {
      kind: 'deploy',
      ref: 'develop',
      branch: 'develop',
      sha: live!.sha,
      commitSubject: develop[2]!.subject,
      releaseId: live!.releaseId,
      previousReleaseId: before!.releaseId,
      steps: planned,
    },
    live!.deployId!,
    live!.preparedAt!,
  );
  Object.assign(ok, {
    state: 'succeeded',
    steps: shipped.steps,
    finishedAt: shipped.finishedAt,
    live: true,
    approvalId: 'apr_seed_deploy_1',
  });
  const failedAt = now - 60 * MINUTE;
  const head = develop[0]!;
  const broken = ranSteps(planned, failedAt, 'build:2');
  const failed = newRun(
    target,
    {
      kind: 'deploy',
      ref: 'develop',
      branch: 'develop',
      sha: head.sha,
      commitSubject: head.subject,
      releaseId: releaseIdFor(folder, failedAt, head.sha),
      previousReleaseId: live!.releaseId,
      steps: planned,
    },
    'dep_seed_staging_2',
    new Date(failedAt).toISOString(),
  );
  Object.assign(failed, {
    state: 'failed',
    steps: broken.steps,
    finishedAt: broken.finishedAt,
    failedStep: 'build:2',
    failedTail: FAILED_BUILD_TAIL,
    error: { code: 'TOOL_FAILED', message: 'build:2 exited with code 1', retryable: false },
  });
  folder.history.unshift({
    deployId: failed.deployId,
    kind: 'deploy',
    releaseId: failed.releaseId,
    sha: failed.sha,
    branch: 'develop',
    by: DEPLOY_USER,
    startedAt: failed.startedAt,
    finishedAt: broken.finishedAt,
    outcome: 'failed',
  });
  const [okRecord] = (
    [
      [ok, shipped.log],
      [failed, broken.log],
    ] as const
  ).map(([run, log]) => {
    const record = newRecord(target, run, null);
    record.log = log;
    addRun(mock, record);
    return record;
  });
  const id = 'tl_seed_deploy_1';
  if (okRecord === undefined || mock.timeline.some((row) => row.event.id === id)) return;
  const entry = timelineEntry(okRecord);
  mock.timeline.push({
    seq: ++mock.timelineSeq,
    event: {
      ...entry,
      id,
      at: shipped.finishedAt,
      actor: { kind: 'user' },
      rung: 'confirm',
      rungSource: 'default',
    },
  });
}

export function seedDeploy(mock: MockState): void {
  if (!mock.projectRecords.has(PROJECT_IDS.shop)) return;
  let staging: UsableTarget;
  let production: UsableTarget;
  try {
    staging = usableTarget(mock, PROJECT_IDS.shop, 'staging');
    production = usableTarget(mock, PROJECT_IDS.shop, 'production');
  } catch {
    return; // the links or the recipe changed since: nothing to seed onto
  }
  // This machine approved staging's recipe already, so the demo deploys straight away; production still asks.
  rememberApproval(mock, staging);
  const now = mock.now().getTime();
  const ago = (minutes: number): number => now - minutes * MINUTE;

  const stagingFolder = deployFolder(mock, staging.server.id, staging.settings.path);
  const develop = branchCommits('develop', now);
  const branch = 'develop';
  release(stagingFolder, ago(3 * 24 * 60), develop[6]!, {
    by: TEAMMATE,
    deployId: 'dep_seed_sam_1',
    branch,
    migrationsRan: 0,
  });
  release(stagingFolder, ago(24 * 60), develop[4]!, {
    by: TEAMMATE,
    deployId: 'dep_seed_sam_2',
    branch,
    migrationsRan: 0,
  });
  release(stagingFolder, ago(120), develop[2]!, {
    by: DEPLOY_USER,
    deployId: 'dep_seed_staging_1',
    branch,
    migrationsRan: 1,
  });
  settle(stagingFolder);
  seedRuns(mock, staging, stagingFolder, now);

  const productionFolder = deployFolder(mock, production.server.id, production.settings.path);
  const main = branchCommits('main', now);
  release(productionFolder, ago(6 * 24 * 60), main[5]!, {
    by: TEAMMATE,
    deployId: 'dep_seed_sam_3',
    branch: 'main',
    migrationsRan: 0,
  });
  release(productionFolder, ago(2 * 24 * 60), main[3]!, {
    by: TEAMMATE,
    deployId: 'dep_seed_sam_4',
    branch: 'main',
    migrationsRan: 1,
  });
  settle(productionFolder);
  productionFolder.lock = {
    deployId: 'dep_seed_sam_5',
    by: TEAMMATE,
    state: 'prepared',
    since: new Date(ago(120)).toISOString(),
    ownerGone: true,
  };
}
