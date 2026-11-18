import {
  BRANCH_STEPS,
  type AccountKind,
  type BranchRunOutcome,
  type BranchRunState,
  type BranchStepState,
  type HandoffEnvelope,
  type PullDetail,
  type ReviewSession,
  type Site,
} from '@suite/contracts';

import { headMoved } from './model';

// The site target's pure rules (review design §3.4, §4.1; WP 14.7): how a pull request runs as a branch site through
// sites' run branch, and what the target bar shows while sites sets it up and once it serves.

/** A pull request's branch site: `pr-<n>` never clashes with a local branch (sites checks it out detached). */
export const pullBranch = (number: number): string => `pr-${number}`;

/** Review Phase 3 plan §3.6: the pull request's base branch, run as its own site beside the branch's. */
export const baseBranch = (number: number): string => `pr-${number}-base`;

/**
 * sites.runBranch's envelope for the base: the base branch's own ref, trusted as any branch of the repository is (no
 * pull request, so no fork warning), seeded as the branch site is.
 */
export function runBaseArgs(
  pull: Pick<PullDetail, 'number' | 'baseRef'>,
  project: { projectId: string; environmentKey: string | null },
): HandoffEnvelope<Omit<RunBranchPayload, 'pullRequest'>> {
  return {
    projectId: project.projectId,
    ...(project.environmentKey === null ? {} : { environmentKey: project.environmentKey }),
    payload: { branch: baseBranch(pull.number), remoteRef: `refs/heads/${pull.baseRef}` },
  };
}

/**
 * What sites fetches: the host's pull request head, which works for pull requests from forks too; on GitLab (review
 * Phase 3 plan §6.6) the merge request's, which sites treats as untrusted as a fork's.
 */
export const pullRemoteRef = (number: number, kind: AccountKind = 'github'): string =>
  kind === 'gitlab' ? `refs/merge-requests/${number}/head` : `refs/pull/${number}/head`;

export interface RunBranchPayload {
  branch: string;
  remoteRef: string;
  pullRequest: { number: number; author: string; fork: boolean; headSha: string };
}

/**
 * sites.runBranch's envelope: the pull request goes with its ref, so sites' plan warns when it comes from a fork, and
 * with the commit the session tested, so sites refuses to run another one: after a push, the head-moved banner offers
 * Start over at the new head instead.
 */
export function runBranchArgs(
  pull: Pick<PullDetail, 'number' | 'author' | 'fork'>,
  testedSha: string,
  project: { projectId: string; environmentKey: string | null },
  kind: AccountKind = 'github',
): HandoffEnvelope<RunBranchPayload> {
  return {
    projectId: project.projectId,
    ...(project.environmentKey === null ? {} : { environmentKey: project.environmentKey }),
    payload: {
      branch: pullBranch(pull.number),
      remoteRef: pullRemoteRef(pull.number, kind),
      pullRequest: { number: pull.number, author: pull.author.login, fork: pull.fork, headSha: testedSha },
    },
  };
}

/** Where a run is: from sites.branches.progress and .finished as they come, or the site's record after a reload. */
export interface BranchRunView {
  runId: string;
  step: string; // a BranchStep, or setup.<n> / build.<n>
  state: BranchRunState;
  /** The step reported done or skipped; the next one hasn't started yet. */
  stepDone: boolean;
  /** A failed step's short reason, written by the core (never raw tool output). */
  detail: string | null;
}

/** A create run's steps in their order (local sites design §9.1): a plan may leave steps out, never reorder them. */
export const CREATE_STEPS: readonly string[] = BRANCH_STEPS.slice(0, BRANCH_STEPS.indexOf('start') + 1);

/** The step without its `.<n>`: setup.2 is a setup step. */
export const stepKind = (step: string): string => step.split('.')[0] ?? step;

/** How far a create run is, 0–100, by its step's place in the order; 0 for a step outside it. */
export function runPercent(run: Pick<BranchRunView, 'step' | 'stepDone'>): number {
  const index = CREATE_STEPS.indexOf(stepKind(run.step));
  if (index < 0) return 0;
  return Math.round(((index + (run.stepDone ? 1 : 0)) / CREATE_STEPS.length) * 100);
}

/** A progress event: a failed step fails the run; a done or skipped one waits for the next step. */
export function runFromProgress(event: {
  runId: string;
  step: string;
  state: BranchStepState;
  detail?: string;
}): BranchRunView {
  return {
    runId: event.runId,
    step: event.step,
    state: event.state === 'failed' ? 'failed' : 'running',
    stepDone: event.state === 'done' || event.state === 'skipped',
    detail: event.detail ?? null,
  };
}

const OUTCOME_STATES: Readonly<Record<BranchRunOutcome, BranchRunState>> = {
  ok: 'done',
  failed: 'failed',
  cancelled: 'cancelled',
};

/** The finished event: the run's outcome, at the step that failed or was cancelled. */
export function runFromFinished(
  event: { runId: string; outcome: BranchRunOutcome; step?: string },
  current: BranchRunView | null,
): BranchRunView {
  const same = current?.runId === event.runId ? current : null;
  return {
    runId: event.runId,
    step: event.step ?? same?.step ?? 'start',
    state: OUTCOME_STATES[event.outcome],
    stepDone: event.outcome === 'ok',
    detail: same?.detail ?? null,
  };
}

/**
 * The run the site's record knows. While that run goes, the live events lead (the record may have been read a step
 * earlier); once it ended, or for another run, the record wins. A failed step's reason only comes in its event.
 */
export function runFromSite(
  site: Pick<Site, 'branch'> | null,
  current: BranchRunView | null,
): BranchRunView | null {
  const recorded = site?.branch?.run ?? null;
  if (recorded === null) return null;
  const same = current?.runId === recorded.runId ? current : null;
  if (same && recorded.state === 'running') return same;
  return { ...recorded, stepDone: recorded.state === 'done', detail: same?.detail ?? null };
}

/** What a branch site shows of itself here. */
export type SeenSite = Pick<Site, 'url' | 'branch'> & { runtime: Pick<Site['runtime'], 'state'> };

/** What the target bar shows for a branch site. */
export type SiteTargetView =
  | { kind: 'waiting' } // no branch site yet: the run waits for Run in sites' dialog
  | { kind: 'running'; step: string; percent: number }
  | { kind: 'failed'; step: string; detail: string | null }
  | { kind: 'cancelled'; step: string }
  | { kind: 'serving'; url: string }
  | { kind: 'idle'; state: Site['runtime']['state'] }; // set up, but not serving now

export function siteTargetView(site: SeenSite | null, run: BranchRunView | null): SiteTargetView {
  if (site === null) return { kind: 'waiting' };
  if (run?.state === 'running') return { kind: 'running', step: run.step, percent: runPercent(run) };
  if (run?.state === 'failed') return { kind: 'failed', step: run.step, detail: run.detail };
  if (run?.state === 'cancelled') return { kind: 'cancelled', step: run.step };
  return site.url === null ? { kind: 'idle', state: site.runtime.state } : { kind: 'serving', url: site.url };
}

/**
 * The commit a set-up branch site serves when it isn't the tested one (someone pushed between starting the session
 * and running it), else null: the session offers Start over at it (§3.4 item 3). A moved head says so in its own
 * banner, with its own Start over.
 */
export function servedCommit(
  session: Pick<ReviewSession, 'testedSha' | 'headSha' | 'state'>,
  site: Pick<Site, 'branch'> | null,
  view: SiteTargetView,
): string | null {
  const served = site?.branch?.head.sha ?? null;
  if (view.kind !== 'serving' && view.kind !== 'idle') return null;
  if (served === null || served === session.testedSha || headMoved(session)) return null;
  return served;
}

/**
 * Open database's arguments for the branch site (§3.4 item 4): its server database by name, on the connection its run
 * used (else the one linked to the environment). Null without a Project, without a database, or for a SQLite file,
 * which `database` doesn't open by name.
 */
export function openDatabaseArgs(
  site: Pick<Site, 'branch' | 'projectId' | 'environmentKey'>,
): HandoffEnvelope<{ database: string }> | null {
  const database = site.branch?.database ?? null;
  if (database === null || database.file !== null || site.projectId === null) return null;
  return {
    projectId: site.projectId,
    ...(site.environmentKey === null ? {} : { environmentKey: site.environmentKey }),
    ...(database.connectionId === null ? {} : { targetId: database.connectionId }),
    payload: { database: database.name },
  };
}
