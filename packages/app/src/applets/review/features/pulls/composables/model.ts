import {
  stepCounts,
  verdictBlocks,
  type BaseChecklists,
  type PreflightWarning,
  type ChecklistChoice,
  type ExtraStep,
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

/** What a pull request's row offers (UI design pass, board AirList): its one action word, under review.pull.action. */
export type PullAction = 'start' | 'continue' | 'testAgain' | 'open';

/** Why it is where it is, after its author and age, under review.pull.reason. */
export type PullReason =
  'requested' | 'testing' | 'newCommits' | 'approved' | 'changesRequested' | 'commented' | 'draft' | 'mine';

export interface PullRow {
  /** Under "Waiting for you" rather than "Everything else". */
  waiting: boolean;
  action: PullAction | null;
  reason: PullReason | null;
}

const VERDICT_REASONS: Record<Verdict, PullReason> = {
  approve: 'approved',
  requestChanges: 'changesRequested',
  comment: 'commented',
};

/**
 * A pull request waits for you while your session on its head is open, or while you were asked to review it and
 * haven't signed its head off. New commits since your session offer Test again; a sign-off on the head says how it went;
 * a draft offers nothing.
 */
export function pullRow(pull: PullSummary): PullRow {
  const last = pull.lastSession;
  const requested = pull.reviewRequestedFromMe;
  if (last !== null && last.testedSha !== pull.headSha)
    return { waiting: requested, action: 'testAgain', reason: 'newCommits' };
  if (last !== null && last.verdict === null) return { waiting: true, action: 'continue', reason: 'testing' };
  if (last !== null && last.verdict !== null)
    return { waiting: false, action: 'open', reason: VERDICT_REASONS[last.verdict] };
  if (pull.draft) return { waiting: false, action: null, reason: 'draft' };
  if (requested) return { waiting: true, action: 'start', reason: 'requested' };
  return { waiting: false, action: 'start', reason: pull.mine ? 'mine' : null };
}

/** The list as the page groups it, each group in the list's order. */
export function groupPulls(pulls: readonly PullSummary[]): { waiting: PullSummary[]; other: PullSummary[] } {
  const waiting: PullSummary[] = [];
  const other: PullSummary[] = [];
  for (const pull of pulls) (pullRow(pull).waiting ? waiting : other).push(pull);
  return { waiting, other };
}

/**
 * The page's stat tiles (UI design pass v2, board AirList): waiting for you, and how many of those ask you; testing
 * now; new commits to test again. A pull request being tested counts once, in Testing now (hunt 6, 21).
 */
export function pullStats(pulls: readonly PullSummary[]): {
  waiting: number;
  asks: number;
  testing: number;
  retest: number;
} {
  const rows = pulls.map(pullRow);
  const count = (reason: PullRow['reason']): number => rows.filter((row) => row.reason === reason).length;
  return {
    waiting: rows.filter((row) => row.waiting && row.reason !== 'testing').length,
    asks: count('requested'),
    testing: count('testing'),
    retest: count('newCommits'),
  };
}

/**
 * The preflight warnings that need the tester (UI design pass: one notice at the top of a page), most important first:
 * each says the sign-off won't count as it should. The rest are facts, said in the page's footer line.
 */
const NOTICE_WARNINGS: readonly PreflightWarning[] = [
  'appNotInstalled',
  'noWriteAccess',
  'statusNotAccepted',
  'checkNameDiffers',
  'approvalsKept',
];

/** The preflight warning the session page shows as its notice, or null. */
export const preflightNotice = (warnings: readonly PreflightWarning[]): PreflightWarning | null =>
  NOTICE_WARNINGS.find((warning) => warnings.includes(warning)) ?? null;

/** §4.2's empty states, plus `error` for a failure none of them explains. */
export type EmptyState =
  'signedOut' | 'noRepository' | 'notFound' | 'rateLimited' | 'error' | 'noPulls' | 'noSelection';

const SIGNED_OUT_CODES = new Set(['ACCOUNT_REQUIRED', 'AUTH_FAILED']);

/**
 * The repository isn't on its host, or the account can't see it: a host answers both alike, and the core says "the
 * App isn't installed" for a GitHub App account that no installation reaches (hunt 6 F1).
 */
export function repositoryUnreachable(error: SuiteError | null): boolean {
  if (error?.code === 'NOT_FOUND') return true;
  const reason = (error?.data as { reason?: unknown } | undefined)?.reason;
  return error?.code === 'REMOTE_FORBIDDEN' && reason === 'appNotInstalled';
}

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
    return repositoryUnreachable(error) ? 'notFound' : 'error';
  }
  if (state.selected !== null) return null;
  return state.pullCount === 0 ? 'noPulls' : 'noSelection';
}

/** How many steps have each result (stepCounts), and how many have none yet. */
export function resultCounts(steps: readonly Pick<ReviewStep, 'result'>[]): ReturnType<typeof stepCounts> & {
  left: number;
} {
  const counts = stepCounts(steps);
  return { ...counts, left: counts.total - counts.pass - counts.fail - counts.blocked - counts.na };
}

/** The order results are drawn and said in: passed, failed, blocked, not applicable, then to do. */
export const RESULT_ORDER = ['pass', 'fail', 'blocked', 'na', 'left'] as const;

/** How far a checklist got, in words for screen readers: "2 passed, 1 failed, 4 to go". */
export function resultsLabel(
  counts: ReturnType<typeof resultCounts>,
  t: (key: string, params: Record<string, unknown>) => string,
  locale: string,
): string {
  const parts = RESULT_ORDER.filter((key) => counts[key] > 0).map((key) =>
    t(`review.steps.${key}`, { n: counts[key] }),
  );
  return new Intl.ListFormat(locale, { type: 'unit' }).format(parts);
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
 * Comment (always offered).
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

/**
 * The tester's own steps as review.sessions.update takes them: a typed title, or (review Phase 3 plan §3.2.4) a
 * suggestion they added, with its detail and mark, so editing the list never drops one.
 */
export const extraStepsOf = (steps: readonly ReviewStep[]): ExtraStep[] =>
  steps
    .filter(isExtra)
    .map((step) =>
      step.suggested ? { title: step.title, detail: step.detail, suggested: true as const } : step.title,
    );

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
