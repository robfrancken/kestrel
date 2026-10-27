import {
  verdictBlocks,
  type BaseChecklists,
  type ChecklistChoice,
  type PullSummary,
  type RepoRef,
  type ReviewSession,
  type ReviewStep,
  type SessionComparison,
  type StepResult,
  type SuiteError,
  type Verdict,
} from '@suite/contracts';

// The applet's pure rules (review design §4.1–§4.2), kept out of the components so they're tested on their own.

export const sha7 = (sha: string): string => sha.slice(0, 7);

export const sameRepo = (a: RepoRef | null, b: RepoRef | null): boolean =>
  a !== null && b !== null && a.host === b.host && a.owner === b.owner && a.name === b.name;

/** One string per repository, for keys and test ids' maps. */
export const repoKey = (repository: RepoRef): string =>
  `${repository.host}/${repository.owner}/${repository.name}`;

export type PillTone = 'success' | 'warning' | 'neutral' | 'danger';

/** A soft pill in the pull request list; `key` names its text under review.pull.pill. */
export interface PullPill {
  key: 'draft' | 'testedEarlier' | 'approved' | 'changesRequested' | 'commented' | 'testing';
  tone: PillTone;
}

const VERDICT_PILLS: Record<Verdict, PullPill> = {
  approve: { key: 'approved', tone: 'success' },
  requestChanges: { key: 'changesRequested', tone: 'danger' },
  comment: { key: 'commented', tone: 'neutral' },
};

/**
 * Draft, then how the user's last session went: on the current head its verdict (or Testing while it is open), on an
 * older commit "Tested an earlier commit". Without a compare (Phase 2) the core can't say how many commits ago.
 */
export function pullPills(pull: PullSummary): PullPill[] {
  const pills: PullPill[] = pull.draft ? [{ key: 'draft', tone: 'neutral' }] : [];
  const last = pull.lastSession;
  if (last === null) return pills;
  if (last.testedSha !== pull.headSha) return [...pills, { key: 'testedEarlier', tone: 'warning' }];
  return [
    ...pills,
    last.verdict === null ? { key: 'testing', tone: 'neutral' } : VERDICT_PILLS[last.verdict],
  ];
}

/** §4.2's empty states, plus `error` for a failure none of them explains. */
export type EmptyState =
  'signedOut' | 'noRepository' | 'notInstalled' | 'rateLimited' | 'error' | 'noPulls' | 'noSelection';

const SIGNED_OUT_CODES = new Set(['ACCOUNT_REQUIRED', 'AUTH_FAILED']);

/** What the session panel shows instead of a pull request, or null when one is open. */
export function emptyState(state: {
  signedIn: boolean;
  repository: RepoRef | null;
  pullsError: SuiteError | null;
  pullCount: number;
  selected: number | null;
}): EmptyState | null {
  const error = state.pullsError;
  if (!state.signedIn || (error !== null && SIGNED_OUT_CODES.has(error.code))) return 'signedOut';
  if (state.repository === null) return 'noRepository';
  if (error !== null) {
    if (error.code === 'RATE_LIMITED') return 'rateLimited';
    const reason = (error.data as { reason?: unknown } | undefined)?.reason;
    if (error.code === 'REMOTE_FORBIDDEN' && reason === 'appNotInstalled') return 'notInstalled';
    return 'error';
  }
  if (state.selected !== null) return null;
  return state.pullCount === 0 ? 'noPulls' : 'noSelection';
}

/** What a key does while a step row (not its note) has the focus (§4.1). */
export type StepKey =
  { kind: 'result'; result: StepResult } | { kind: 'move'; by: 1 | -1 } | { kind: 'note' };

const RESULT_KEYS: Record<string, StepResult> = { p: 'pass', f: 'fail', b: 'blocked', n: 'na' };

export function stepKey(
  event: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey'>,
): StepKey | null {
  if (event.metaKey || event.ctrlKey || event.altKey) return null;
  if (event.key === 'ArrowDown') return { kind: 'move', by: 1 };
  if (event.key === 'ArrowUp') return { kind: 'move', by: -1 };
  if (event.key === 'Enter') return { kind: 'note' };
  const result = RESULT_KEYS[event.key.toLowerCase()];
  return result === undefined ? null : { kind: 'result', result };
}

/**
 * The verdict the finish dialog starts on: Approve when it can be chosen, Request changes after a failed step, else
 * Comment only (always offered).
 */
export function defaultVerdict(session: Pick<ReviewSession, 'mine' | 'steps'>): Verdict {
  const blocks = verdictBlocks(session);
  if (blocks.approve === null) return 'approve';
  if (blocks.requestChanges === null && session.steps.some((step) => step.result === 'fail'))
    return 'requestChanges';
  return 'comment';
}

/** Someone pushed since the session started (§4.1's banner); a superseded session is history. */
export const headMoved = (session: Pick<ReviewSession, 'headSha' | 'testedSha' | 'state'>): boolean =>
  session.state !== 'superseded' && session.headSha !== session.testedSha;

// Review Phase 2 plan §3.1 and §3.2 (PR 9): the re-test banner, a retargeted pull request, and a step after Update.

/** The pull request now targets another base than the one the session was tested against. */
export const baseChanged = (session: Pick<ReviewSession, 'baseRef' | 'currentBaseRef' | 'state'>): boolean =>
  session.state !== 'superseded' && session.currentBaseRef !== session.baseRef;

/**
 * Withdraw the QA check… is offered after a retarget, while the session's latest posted Approve put its record on the
 * pull request's current head (the core checks the rest: that it was this tester's).
 */
export function canWithdraw(
  session: Pick<ReviewSession, 'baseRef' | 'currentBaseRef' | 'state' | 'headSha' | 'submissions'>,
): boolean {
  if (!baseChanged(session)) return false;
  const approved = session.submissions
    .filter((sub) => sub.state === 'posted' && sub.verdict === 'approve' && sub.record !== null)
    .at(-1);
  return approved?.sha === session.headSha;
}

/** What the re-test banner says: new commits and steps to re-test, or that the history changed (every step). */
export type CompareLine =
  | { kind: 'ahead'; commits: number; retest: number; tested: string; head: string }
  | { kind: 'rewritten'; tested: string; head: string };

export function compareLine(comparison: SessionComparison): CompareLine {
  const tested = sha7(comparison.testedSha);
  const head = sha7(comparison.headSha);
  if (comparison.status !== 'ahead' || comparison.truncated || comparison.aheadBy === null)
    return { kind: 'rewritten', tested, head };
  return { kind: 'ahead', commits: comparison.aheadBy, retest: comparison.retest.length, tested, head };
}

/** A step's mark after Update: its result carried from an older commit, or waiting to be tested again. */
export type StepMark =
  | { kind: 'carried'; sha: string }
  | { kind: 'retest'; was: { result: StepResult; sha: string; note: string } | null };

export function stepMark(step: Pick<ReviewStep, 'retest' | 'previous' | 'result'>): StepMark | null {
  const { previous } = step;
  if (step.retest)
    return {
      kind: 'retest',
      was:
        previous === null ? null : { result: previous.result, sha: sha7(previous.sha), note: previous.note },
    };
  return previous !== null && step.result !== null ? { kind: 'carried', sha: sha7(previous.sha) } : null;
}

/** The tester's own steps added to a session (ids `added-<slug>`, review.sessions.update's `extraSteps`). */
const isExtra = (step: Pick<ReviewStep, 'id' | 'addedByTester'>): boolean =>
  step.addedByTester && step.id.startsWith('added-');

export const extraStepTitles = (steps: readonly ReviewStep[]): string[] =>
  steps.filter(isExtra).map((step) => step.title);

/** The checklist a session started with, to start it over (Start over at <head>). */
export function checklistChoiceOf(
  session: Pick<ReviewSession, 'checklist' | 'steps'> & Partial<Pick<ReviewSession, 'explore'>>,
): ChecklistChoice {
  const { checklist } = session;
  if (checklist.kind === 'explore' && session.explore)
    return { kind: 'explore', charter: session.explore.charter, minutes: session.explore.minutes };
  if (checklist.kind === 'file' && checklist.id !== null) return { kind: 'file', id: checklist.id };
  if (checklist.kind === 'adhoc')
    return {
      kind: 'adhoc',
      name: checklist.name,
      steps: session.steps.filter((step) => !isExtra(step)).map((step) => step.title),
    };
  return { kind: 'builtIn' };
}

/** The base branch's default checklist, else its first, else the built-in one (§3.3). */
export function defaultChecklistChoice(lists: BaseChecklists | null): ChecklistChoice {
  const found = lists?.checklists.find((list) => list.default) ?? lists?.checklists[0];
  return found ? { kind: 'file', id: found.id } : { kind: 'builtIn' };
}

/** A site on this machine, as main's allow-list words it: 127.0.0.1, [::1], localhost or a name under .localhost. */
const LOOPBACK_HOST = /^(?:127\.0\.0\.1|\[::1\]|(?:[a-z0-9-]+\.)*localhost)$/;

/** `localhost`, a `*.localhost` name, 127.0.0.1 or `[::1]`, as a URL's hostname writes it. */
export const isLoopbackName = (host: string): boolean => LOOPBACK_HOST.test(host);

/**
 * What main opens (§3.1): https, and http to a loopback host with an explicit port (a branch site, artisan serve).
 * Any other address is offered to copy.
 */
export function targetAction(url: string): 'open' | 'copy' {
  try {
    const parsed = new URL(url);
    if (parsed.username !== '' || parsed.password !== '') return 'copy';
    if (parsed.protocol === 'https:') return 'open';
    return parsed.protocol === 'http:' && parsed.port !== '' && LOOPBACK_HOST.test(parsed.hostname)
      ? 'open'
      : 'copy';
  } catch {
    return 'copy';
  }
}

export const RECENT_MAX = 8;

/** The recent repositories with `repository` first. */
export const withRecent = (recent: readonly RepoRef[], repository: RepoRef): RepoRef[] =>
  [repository, ...recent.filter((r) => !sameRepo(r, repository))].slice(0, RECENT_MAX);
