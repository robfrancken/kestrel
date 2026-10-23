import {
  DEPLOY_FAILED_TAIL_MAX_BYTES,
  DEPLOY_FINAL_STATES,
  DEPLOY_RELEASE_ID_PATTERN,
  isSuiteError,
  suiteError,
  type DeployCommit,
  type DeployLockedData,
  type DeployRun,
  type DeployRunState,
  type PreviewRequiredData,
  type SuiteError,
} from '@suite/contracts';
import type { SshSession } from '@suite/ssh';

import { redact } from '#core/server/logger';
import type { OriginPort } from '#core/services';
import type { RunChannel } from './channel';
import type { ResolvedDeployRecipe } from './recipe';
import { refusal } from './refusals';
import { ABANDONED_AFTER_MINUTES } from './runner/layout';
import type {
  ServerDeployState,
  StageEvent,
  StageHandle,
  StageMigrations,
  StageName,
  StageScript,
  StageStepState,
} from './runner/types';
import { cutUtf8, tailUtf8 } from './text';
import type { RunLabels } from './timeline';

// A run this core is driving (deploy applet design §3.4–§3.7): what it keeps in memory while it follows the run's
// stages, the small facts the run engine (runs.ts) decides with, and how one stage event changes the run.

/** A failed step's tail: its last lines (DEPLOY-8). */
export const TAIL_LINES = 100;

export const SHA = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

export const isFinal = (state: DeployRunState): boolean => DEPLOY_FINAL_STATES.includes(state);

/** A run this core is driving: its record and what follows it. */
export interface ActiveRun {
  run: DeployRun;
  serverId: string;
  recipe: ResolvedDeployRecipe;
  /** The environment's branch, which the plan compares the ref with. */
  environmentBranch: string;
  labels: RunLabels;
  /** `<server name>:<path>`: the approval's target. */
  label: string;
  /** The window that started it, while it is open: it gets output, and its approval runs an `allow` plan. */
  origin: OriginPort | null;
  channel: RunChannel;
  session: Promise<SshSession> | null;
  handle: StageHandle | null;
  stage: StageName | null;
  /** The stage the approval starts, built with the plan, whose hash covers its text. */
  next: StageScript | null;
  migrations: StageMigrations | null;
  commits: { commit: DeployCommit; commits: DeployCommit[]; more: number } | null;
  /** The release that was live when the run began, as the server's metadata names it: the plan's `previous`. */
  liveRelease: { releaseId: string; sha: string | null } | null;
  /** Rollback: the migrations the release being left ran, for the plan's warning. */
  leavingMigrations: number;
  /** An `allow` plan goes on by itself (§3.6 step 6); not after a re-attach. */
  auto: boolean;
  approving: boolean;
  stopping: boolean;
  /** The timeline has the run's start entry. */
  recorded: boolean;
  /** Each running step's output so far: a failed step's tail (DEPLOY-8). */
  tails: Map<string, string>;
  timer: NodeJS.Timeout | null;
  /** The core is closing: nothing more is followed or sent. */
  closed: boolean;
  done: Promise<void>;
  settle: () => void;
}

export const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms).unref?.();
  });

export const errorOf = (error: unknown): SuiteError =>
  isSuiteError(error)
    ? { code: error.code, message: error.message, retryable: error.retryable }
    : { code: 'INTERNAL', message: 'The deploy failed unexpectedly', retryable: false };

export const notWaiting = (deployId: string) =>
  refusal('INVALID_INPUT', 'notWaiting', `Deploy ${deployId} isn’t waiting for approval`);

/** PREVIEW_REQUIRED, as every approval in the suite: the plan the user saw isn't the one that would run. */
export const stalePlan = (target: string, reason: PreviewRequiredData['reason']) =>
  suiteError(
    'PREVIEW_REQUIRED',
    reason === 'expired' ? 'The plan is older than 15 minutes' : 'The plan has changed since you saw it',
    {
      hint: 'Refresh the plan, then approve it.',
      data: { riskClass: 'deploy', target, reason } satisfies PreviewRequiredData,
    },
  );

/** The lock state a run of this machine's holds. */
export const lockState = (run: DeployRun): DeployLockedData['state'] =>
  run.state === 'preparing' && run.kind === 'deploy' && run.strategy === 'releases'
    ? 'preparing'
    : run.state === 'awaitingApproval' || run.state === 'preparing'
      ? 'prepared'
      : 'activating';

/** The live release in the server's state, with its SHA when its metadata has one. */
export const liveReleaseOf = (state: ServerDeployState): { releaseId: string; sha: string | null } | null => {
  if (state.current === null) return null;
  const sha = state.releases.find((r) => r.releaseId === state.current)?.sha ?? null;
  return { releaseId: state.current, sha: sha !== null && SHA.test(sha) ? sha : null };
};

/** A server lock the next prepare would discard itself: prepared, and abandoned (§3.6). */
export const abandoned = (lock: NonNullable<ServerDeployState['lock']>, now: number): boolean =>
  lock.state === 'prepared' && now - Date.parse(lock.since) >= ABANDONED_AFTER_MINUTES * 60 * 1000;

/**
 * A step event applied to its step: a start clears its timing and opens its tail in `tails`; an end sets its state,
 * duration and exit code, and drops the tail of a step that went well. Deploy runs and server jobs share it.
 */
export function updateStep<Id extends string>(
  step: {
    id: Id;
    state: string;
    startedAt: string | null;
    durationMs: number | null;
    exitCode: number | null;
  },
  event: { state: StageStepState; at: string; exitCode: number | null },
  tails: Map<Id, string>,
): void {
  if (event.state === 'running') {
    Object.assign(step, { state: 'running', startedAt: event.at, durationMs: null, exitCode: null });
    tails.set(step.id, '');
    return;
  }
  const took = step.startedAt === null ? NaN : Date.parse(event.at) - Date.parse(step.startedAt);
  Object.assign(step, {
    state: event.state,
    durationMs: Number.isFinite(took) ? Math.max(0, took) : null,
    exitCode: event.exitCode,
  });
  if (event.state === 'ok') tails.delete(step.id);
}

/**
 * Applies one of a stage's events to the run (step events are idempotent, so a re-attach can replay a log from byte 0)
 * and tells the windows. `save` keeps the record.
 */
export function applyStageEvent(
  a: ActiveRun,
  event: Exclude<StageEvent, { type: 'stage' }>,
  save: (a: ActiveRun) => void,
): void {
  const { run } = a;
  switch (event.type) {
    case 'step': {
      const step = run.steps.find((s) => s.id === event.id);
      if (!step) return;
      updateStep(step, event, a.tails);
      a.channel.step(step);
      save(a);
      return;
    }
    case 'release':
      if (!DEPLOY_RELEASE_ID_PATTERN.test(event.releaseId) || !SHA.test(event.sha)) return;
      run.releaseId = event.releaseId;
      run.sha = event.sha;
      run.previousReleaseId = event.previousReleaseId;
      save(a);
      a.channel.changed();
      return;
    case 'commits':
      if (!SHA.test(event.commit.sha)) return;
      a.commits = { commit: event.commit, commits: event.commits, more: event.more };
      run.sha = event.commit.sha;
      run.commitSubject = cutUtf8(event.commit.subject, 1000);
      save(a);
      a.channel.changed();
      return;
    case 'migrations': {
      const { driver, pending, tableMissing, error } = event;
      a.migrations = { driver, pending, tableMissing, error };
      return;
    }
    case 'output': {
      const text = redact(event.text) as string;
      a.channel.output(event.stepId, text);
      if (event.stepId !== null && a.tails.has(event.stepId))
        a.tails.set(
          event.stepId,
          tailUtf8((a.tails.get(event.stepId) ?? '') + text, DEPLOY_FAILED_TAIL_MAX_BYTES, TAIL_LINES),
        );
      return;
    }
  }
}
