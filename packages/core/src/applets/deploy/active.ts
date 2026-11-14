import {
  DEPLOY_FAILED_TAIL_MAX_BYTES,
  DEPLOY_FINAL_STATES,
  DEPLOY_RELEASE_ID_PATTERN,
  isSuiteError,
  suiteError,
  type DeployCommit,
  type DeployLockedData,
  type DeployRun,
  type DeployRunServer,
  type DeployRunState,
  type DeployTimelineGate,
  type PreviewRequiredData,
  type SuiteError,
} from '@suite/contracts';
import type { SshSession } from '@suite/ssh';

import { redact } from '#core/server/logger';
import type { OriginPort } from '#core/services';
import type { RunChannel } from './channel';
import type { ResolvedDeployRecipe } from './recipe';
import type { RecipeProcess } from './recipe-approval';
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
import type { TarSummary } from './tar-check';
import type { LocalSource, UploadCommits } from './upload';

// A run this core is driving (deploy applet design §3.4–§3.7): what it keeps in memory while it follows the run's
// stages, the small facts the run engine (runs.ts) decides with, and how one stage event changes the run. A run on
// several Servers (deploy Phase 2 plan §3.7) follows one leg per Server, each with its own session and stage.

/** A failed step's tail: its last lines (DEPLOY-8). */
export const TAIL_LINES = 100;

/** How long a cancel waits for a stage to end after the runner's cancel (which waits up to 10 s itself). */
export const CANCEL_WAIT_MS = 30_000;

export const SHA = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

export const isFinal = (state: DeployRunState): boolean => DEPLOY_FINAL_STATES.includes(state);

/** What follows one stage on one Server: the run itself on one Server, or one leg of a run on several. */
export interface StageFollower {
  serverId: string;
  session: Promise<SshSession> | null;
  handle: StageHandle | null;
  stage: StageName | null;
  timer: NodeJS.Timeout | null;
  /** Each running step's output so far: a failed step's tail (DEPLOY-8). */
  tails: Map<string, string>;
}

/** One Server's leg of a run on several (deploy Phase 2 plan §3.7). */
export interface ActiveLeg extends StageFollower {
  /** Its record: an element of the run's `servers`, which the store keeps. */
  record: DeployRunServer;
  /** `<server name>:<path>`. */
  label: string;
  /** The stages the approval starts on this Server, built with the plan: preswitch and switch, or a rollback. */
  next: StageScript[];
  /** The switch script's upload while the preswitch runs: whether it went up. */
  uploaded: Promise<boolean> | null;
  /** The release that was live on this Server when the run began. */
  liveRelease: { releaseId: string; sha: string | null } | null;
  /** Why this leg's stage failed, for the run's error. */
  error: SuiteError | null;
}

/** A run this core is driving: its record and what follows it. */
export interface ActiveRun extends StageFollower {
  run: DeployRun;
  /** The migrate Server: the only one, or the one that runs migrations. */
  serverId: string;
  /** Every Server's leg, the migrate one first; [] for a run on one Server, which follows its stage itself. */
  legs: ActiveLeg[];
  recipe: ResolvedDeployRecipe;
  /** The worker, scheduler and cron lines its recipe's approval covers with it (deploy Phase 2 plan Q9). */
  processes: RecipeProcess[];
  /** Whether its environment runs the smoke checks after each deploy, which the approval covers too (2.38.0). */
  smokeAfterDeploy: boolean;
  /** The environment's branch, which the plan compares the ref with. */
  environmentBranch: string;
  labels: RunLabels;
  /** `<server name>:<path>`: the approval's target. */
  label: string;
  /** The window that started it, while it is open: it gets output, and its approval runs an `allow` plan. */
  origin: OriginPort | null;
  channel: RunChannel;
  /** The stage the approval starts, built with the plan, whose hash covers its text. */
  next: StageScript | null;
  migrations: StageMigrations | null;
  commits: { commit: DeployCommit; commits: DeployCommit[]; more: number } | null;
  /** The upload source (deploy Phase 2 plan PR 18): the archive's size, as the migrate Server's prepare reported it. */
  upload: { bytes: number } | null;
  /**
   * The upload source's commit in this machine's Project folder, resolved as the run started, and what each Server's
   * prepare is told of it; null when the Servers fetch, and for a run this core re-attached (its prepares have it).
   */
  local: {
    source: LocalSource;
    sha: string;
    commits: UploadCommits | null;
    /** The archive each Server received, by Server, as this machine counted it: the plan's hash covers them. */
    sent: Map<string, TarSummary>;
  } | null;
  /** The release that was live when the run began, as the server's metadata names it: the plan's `previous`. */
  liveRelease: { releaseId: string; sha: string | null } | null;
  /** Rollback: the migrations the release being left ran, for the plan's warning. */
  leavingMigrations: number;
  /** An `allow` plan goes on by itself (§3.6 step 6); not after a re-attach. */
  auto: boolean;
  approving: boolean;
  stopping: boolean;
  /** Aborted by a cancel: stops what the core does for the run itself, such as an upload still going. */
  abort: AbortController;
  /** The timeline has the run's start entry. */
  recorded: boolean;
  /** The release gates the approval went on, with any override, for the timeline (WP 15.8); kept in the store. */
  gates: DeployTimelineGate[];
  /**
   * A rollback whose release (every Server's) was live before: exempt from the release gates. False otherwise, and
   * after a re-attach, so a rollback the core can't vouch for is gated (review of #309).
   */
  liveBefore: boolean;
  /**
   * Review Phase 3 plan §3.4 (PR 6): the commit live on the environment when the run started, every Server agreeing
   * (liveCommit), which the release gates check every pull request since. Null when that can't be told, and after a
   * re-attach: a required gate then answers unknown, never approved.
   */
  since: string | null;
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
 * and tells the windows. `save` keeps the record. On several Servers, `leg` is the Server it came from: its steps and
 * release change, and the run's own fields follow the migrate Server's (deploy Phase 2 plan §3.7).
 */
export function applyStageEvent(
  a: ActiveRun,
  event: Exclude<StageEvent, { type: 'stage' }>,
  save: (a: ActiveRun) => void,
  leg?: ActiveLeg,
): void {
  const { run } = a;
  const own = leg === undefined || leg.record.migrate;
  const source = own ? undefined : leg?.serverId;
  const tails = leg?.tails ?? a.tails;
  switch (event.type) {
    case 'step': {
      const step = (leg?.record.steps ?? run.steps).find((s) => s.id === event.id);
      if (!step) return;
      updateStep(step, event, tails);
      a.channel.step(step, source);
      save(a);
      return;
    }
    case 'release': {
      if (!DEPLOY_RELEASE_ID_PATTERN.test(event.releaseId) || !SHA.test(event.sha)) return;
      const release = {
        releaseId: event.releaseId,
        sha: event.sha,
        previousReleaseId: event.previousReleaseId,
      };
      if (leg) Object.assign(leg.record, release);
      if (own) Object.assign(run, release);
      save(a);
      a.channel.changed();
      return;
    }
    case 'commits':
      if (!SHA.test(event.commit.sha)) return;
      if (leg) leg.record.sha = event.commit.sha;
      if (own) {
        a.commits = { commit: event.commit, commits: event.commits, more: event.more };
        run.sha = event.commit.sha;
        run.commitSubject = cutUtf8(event.commit.subject, 1000);
      }
      save(a);
      a.channel.changed();
      return;
    case 'upload':
      if (own) a.upload = { bytes: event.bytes };
      return;
    case 'migrations': {
      if (!own) return;
      const { driver, pending, tableMissing, error } = event;
      a.migrations = { driver, pending, tableMissing, error };
      return;
    }
    case 'output': {
      const text = redact(event.text) as string;
      a.channel.output(event.stepId, text, source);
      if (event.stepId !== null && tails.has(event.stepId))
        tails.set(
          event.stepId,
          tailUtf8((tails.get(event.stepId) ?? '') + text, DEPLOY_FAILED_TAIL_MAX_BYTES, TAIL_LINES),
        );
      return;
    }
  }
}
