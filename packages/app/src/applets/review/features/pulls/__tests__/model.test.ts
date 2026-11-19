import {
  BUILT_IN_CHECKLIST,
  suiteError,
  toSuiteError,
  type BaseChecklists,
  type PullSummary,
  type ReviewSession,
  type ReviewStep,
} from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import {
  baseChanged,
  canWithdraw,
  checklistChoiceOf,
  compareLine,
  defaultChecklistChoice,
  defaultVerdict,
  emptyState,
  extraStepsOf,
  groupPulls,
  headMoved,
  preflightNotice,
  pullRow,
  pullStats,
  resultCounts,
  sameRepo,
  sha7,
  stepKey,
  stepMark,
  targetAction,
  withRecent,
} from '../composables/model';

// Review design §4.1–§4.2: what each pull request in the list offers, which empty state shows, the step row's keys, the verdict the
// finish dialog starts on, the head-moved banner, and how Open or Copy is offered for a URL target.

const SHOP = { host: 'github.com', owner: 'acme', name: 'shop' };
const sha = (prefix: string): string => prefix.padEnd(40, '0');

function pull(patch: Partial<PullSummary> = {}): PullSummary {
  return {
    repository: SHOP,
    number: 128,
    title: 'Add bulk refunds',
    url: 'https://github.com/acme/shop/pull/128',
    author: { login: 'ana-dev', association: 'MEMBER' },
    headRef: 'feature/refunds',
    headSha: sha('3f2a1c0'),
    baseRef: 'main',
    fork: false,
    draft: false,
    updatedAt: '2026-10-21T10:00:00.000Z',
    reviewRequestedFromMe: true,
    mine: false,
    lastSession: null,
    ...patch,
  };
}

const step = (id: string, patch: Partial<ReviewStep> = {}): ReviewStep => ({
  id,
  title: id,
  detail: null,
  paths: [],
  addedByTester: false,
  fromPullRequest: false,
  retest: false,
  previous: null,
  evidence: 0,
  roles: [],
  captures: 0,
  result: null,
  note: '',
  ...patch,
});

function session(patch: Partial<ReviewSession> = {}): ReviewSession {
  return {
    id: 's1',
    repository: SHOP,
    number: 128,
    title: 'Add bulk refunds',
    author: 'ana-dev',
    mine: false,
    baseRef: 'main',
    currentBaseRef: 'main',
    testedSha: sha('3f2a1c0'),
    headSha: sha('3f2a1c0'),
    checklist: { kind: 'file', id: 'smoke', name: 'Smoke test', check: 'QA', source: null },
    steps: [step('a'), step('b')],
    target: { kind: 'none' },
    environment: { os: 'macOS 26', browser: null },
    projectId: null,
    environmentKey: null,
    state: 'open',
    submissions: [],
    updatedFrom: null,
    mode: 'qa',
    explore: null,
    createdAt: '2026-10-21T10:00:00.000Z',
    updatedAt: '2026-10-21T10:00:00.000Z',
    ...patch,
  };
}

describe('a pull request in the list', () => {
  const last = (testedSha: string, verdict: 'approve' | 'requestChanges' | 'comment' | null) => ({
    id: 's',
    testedSha: sha(testedSha),
    verdict,
    state: verdict === null ? ('open' as const) : ('submitted' as const),
  });

  it('waits for you when you were asked, with Start testing', () => {
    expect(pullRow(pull())).toEqual({ waiting: true, action: 'start', reason: 'requested' });
  });

  it('waits for you while your session on its head is open, with Continue', () => {
    expect(pullRow(pull({ reviewRequestedFromMe: false, lastSession: last('3f2a1c0', null) }))).toEqual({
      waiting: true,
      action: 'continue',
      reason: 'testing',
    });
  });

  it('offers Test again once new commits came after your session', () => {
    const moved = pull({ reviewRequestedFromMe: false, lastSession: last('5c4d3e2', 'approve') });
    expect(pullRow(moved)).toEqual({ waiting: false, action: 'testAgain', reason: 'newCommits' });
    expect(pullRow({ ...moved, reviewRequestedFromMe: true }).waiting).toBe(true);
  });

  it('says how your sign-off on its head went, and opens it', () => {
    const signed = (verdict: 'approve' | 'requestChanges' | 'comment') =>
      pullRow(pull({ lastSession: last('3f2a1c0', verdict) }));
    expect(signed('approve')).toEqual({ waiting: false, action: 'open', reason: 'approved' });
    expect(signed('requestChanges').reason).toBe('changesRequested');
    expect(signed('comment').reason).toBe('commented');
  });

  it('offers nothing on a draft, and Start testing on the rest', () => {
    expect(pullRow(pull({ draft: true }))).toEqual({ waiting: false, action: null, reason: 'draft' });
    expect(pullRow(pull({ reviewRequestedFromMe: false, mine: true }))).toEqual({
      waiting: false,
      action: 'start',
      reason: 'mine',
    });
    expect(pullRow(pull({ reviewRequestedFromMe: false }))).toEqual({
      waiting: false,
      action: 'start',
      reason: null,
    });
  });

  it('groups the list into waiting for you and everything else, keeping its order', () => {
    const a = pull({ number: 1, reviewRequestedFromMe: false });
    const b = pull({ number: 2 });
    const c = pull({ number: 3, draft: true });
    const d = pull({ number: 4, reviewRequestedFromMe: false, lastSession: last('3f2a1c0', null) });
    const groups = groupPulls([a, b, c, d]);
    expect(groups.waiting.map((p) => p.number)).toEqual([2, 4]);
    expect(groups.other.map((p) => p.number)).toEqual([1, 3]);
  });
});

describe('the stat tiles', () => {
  const testing = { id: 's', testedSha: sha('3f2a1c0'), verdict: null, state: 'open' as const };
  const moved = {
    id: 's',
    testedSha: sha('5c4d3e2'),
    verdict: 'approve' as const,
    state: 'submitted' as const,
  };

  it('count a pull request being tested once: in Testing now, not also in Waiting for you (hunt 6, 21)', () => {
    const asked = pull({ number: 1 });
    const inTest = pull({ number: 2, lastSession: testing });
    const again = pull({ number: 3, lastSession: moved });
    const other = pull({ number: 4, reviewRequestedFromMe: false });
    expect(pullStats([asked, inTest, again, other])).toEqual({ waiting: 2, asks: 1, testing: 1, retest: 1 });
  });
});

describe('the preflight notice', () => {
  it('is the warning that most needs the tester, and never a plain fact', () => {
    expect(preflightNotice(['advisoryOnly', 'reviewsNotRequired', 'ownPullRequest'])).toBeNull();
    expect(preflightNotice(['advisoryOnly', 'checkNameDiffers', 'noWriteAccess'])).toBe('noWriteAccess');
    expect(preflightNotice(['approvalsKept', 'appNotInstalled'])).toBe('appNotInstalled');
  });
});

describe('result counts', () => {
  it('counts each result and the steps still to go', () => {
    const steps = [step('a', { result: 'pass' }), step('b', { result: 'fail' }), step('c'), step('d')];
    expect(resultCounts(steps)).toEqual({ total: 4, pass: 1, fail: 1, blocked: 0, na: 0, left: 2 });
  });
});

const err = (...args: Parameters<typeof suiteError>) => toSuiteError(suiteError(...args));

describe('empty states', () => {
  const base = {
    signedIn: true,
    repository: SHOP,
    pullsError: null,
    pullCount: 3,
    selected: null,
  };

  it('asks to sign in first', () => {
    expect(emptyState({ ...base, signedIn: false })).toBe('signedOut');
    expect(emptyState({ ...base, pullsError: err('ACCOUNT_REQUIRED', 'No account') })).toBe('signedOut');
    expect(emptyState({ ...base, pullsError: err('AUTH_FAILED', 'Expired') })).toBe('signedOut');
  });

  it('asks for a repository, then explains one it can’t find or see, or a used-up limit', () => {
    expect(emptyState({ ...base, repository: null })).toBe('noRepository');
    // Hunt 6 F1: the host answers a missing repository and one the App can't see alike, so both say so.
    expect(
      emptyState({
        ...base,
        pullsError: err('REMOTE_FORBIDDEN', 'Not installed', { data: { reason: 'appNotInstalled' } }),
      }),
    ).toBe('notFound');
    expect(emptyState({ ...base, pullsError: err('NOT_FOUND', 'acme/nope not found') })).toBe('notFound');
    expect(
      emptyState({
        ...base,
        pullsError: err('REMOTE_FORBIDDEN', 'No permission', { data: { reason: 'permission' } }),
      }),
    ).toBe('error');
    expect(
      emptyState({ ...base, pullsError: err('RATE_LIMITED', 'Limit', { data: { resetAt: 'x' } }) }),
    ).toBe('rateLimited');
  });

  it('shows an error it has no state for as an error', () => {
    expect(emptyState({ ...base, pullsError: err('CONNECTION_REFUSED', 'Down') })).toBe('error');
  });

  it('says when the filter leaves nothing, and asks to pick one otherwise', () => {
    expect(emptyState({ ...base, pullCount: 0 })).toBe('noPulls');
    expect(emptyState(base)).toBe('noSelection');
    expect(emptyState({ ...base, selected: 128 })).toBeNull();
  });
});

describe('step row keys', () => {
  const key = (k: string, mods: { metaKey?: boolean; ctrlKey?: boolean } = {}) =>
    stepKey({ key: k, metaKey: false, ctrlKey: false, altKey: false, ...mods });

  it('maps P, F, B and N to a result, either case', () => {
    expect(key('p')).toEqual({ kind: 'result', result: 'pass' });
    expect(key('F')).toEqual({ kind: 'result', result: 'fail' });
    expect(key('b')).toEqual({ kind: 'result', result: 'blocked' });
    expect(key('n')).toEqual({ kind: 'result', result: 'na' });
  });

  it('moves with the arrows and edits the note with Enter', () => {
    expect(key('ArrowDown')).toEqual({ kind: 'move', by: 1 });
    expect(key('ArrowUp')).toEqual({ kind: 'move', by: -1 });
    expect(key('Enter')).toEqual({ kind: 'note' });
  });

  it('leaves chords and other keys alone', () => {
    expect(key('p', { metaKey: true })).toBeNull();
    expect(key('Enter', { ctrlKey: true })).toBeNull();
    expect(key('x')).toBeNull();
    expect(key('ArrowLeft')).toBeNull();
  });
});

describe('the finish dialog’s first verdict', () => {
  it('starts on Approve when it can, Request changes after a failure, else Comment', () => {
    expect(defaultVerdict(session({ steps: [step('a', { result: 'pass' })] }))).toBe('approve');
    expect(defaultVerdict(session({ steps: [step('a', { result: 'fail' })] }))).toBe('requestChanges');
    expect(defaultVerdict(session({ steps: [step('a')] }))).toBe('comment');
    expect(defaultVerdict(session({ mine: true, steps: [step('a', { result: 'fail' })] }))).toBe('comment');
  });
});

describe('the session', () => {
  it('notices a head that moved, until the session is superseded', () => {
    expect(headMoved(session())).toBe(false);
    expect(headMoved(session({ headSha: sha('d4c3b2a') }))).toBe(true);
    expect(headMoved(session({ headSha: sha('d4c3b2a'), state: 'superseded' }))).toBe(false);
  });

  it("lists the tester's own steps as update takes them, a suggestion with its detail (plan §3.2.4)", () => {
    const steps = [
      step('a'),
      step('added-check-emails', { title: 'Check emails', addedByTester: true }),
      step('added-refund-twice', {
        title: 'Refund twice',
        detail: 'From two tabs.',
        addedByTester: true,
        suggested: true,
      }),
    ];
    expect(extraStepsOf(steps)).toEqual([
      'Check emails',
      { title: 'Refund twice', detail: 'From two tabs.', suggested: true },
    ]);
  });

  it('starts over with the checklist it has', () => {
    expect(checklistChoiceOf(session())).toEqual({ kind: 'file', id: 'smoke' });
    expect(
      checklistChoiceOf(
        session({ checklist: { kind: 'builtIn', id: null, name: 'Smoke test', check: 'QA', source: null } }),
      ),
    ).toEqual({ kind: 'builtIn' });
    const adhoc = session({
      checklist: { kind: 'adhoc', id: null, name: 'Quick look', check: 'QA', source: null },
      steps: [
        step('home', { title: 'Home loads', addedByTester: true }),
        step('added-more', { title: 'More', addedByTester: true }),
      ],
    });
    expect(checklistChoiceOf(adhoc)).toEqual({ kind: 'adhoc', name: 'Quick look', steps: ['Home loads'] });
  });
});

describe('the checklist a session starts with', () => {
  const lists = (patch: Partial<BaseChecklists> = {}): BaseChecklists => ({
    checklists: [
      { ...BUILT_IN_CHECKLIST, id: 'design', name: 'Design review', default: false },
      { ...BUILT_IN_CHECKLIST, id: 'smoke', default: true },
    ],
    check: 'QA',
    source: { ref: 'main', sha: 'abc' },
    problem: null,
    ...patch,
  });

  it("is the file's default, else its first, else the built-in one", () => {
    expect(defaultChecklistChoice(lists())).toEqual({ kind: 'file', id: 'smoke' });
    expect(
      defaultChecklistChoice(
        lists({ checklists: lists().checklists.map((c) => ({ ...c, default: false })) }),
      ),
    ).toEqual({ kind: 'file', id: 'design' });
    expect(defaultChecklistChoice(lists({ checklists: [] }))).toEqual({ kind: 'builtIn' });
    expect(defaultChecklistChoice(null)).toEqual({ kind: 'builtIn' });
  });
});

describe('helpers', () => {
  it('shortens a commit to seven characters', () => {
    expect(sha7(sha('3f2a1c0'))).toBe('3f2a1c0');
  });

  it('opens what main opens, https and a local site, and offers Copy for the rest', () => {
    expect(targetAction('https://staging.acme.com/')).toBe('open');
    expect(targetAction('http://127.0.0.1:8000/')).toBe('open');
    expect(targetAction('http://pr-128.shop.localhost:8080/')).toBe('open');
    expect(targetAction('http://localhost/')).toBe('copy');
    expect(targetAction('http://staging.acme.com:8080/')).toBe('copy');
    expect(targetAction('not a url')).toBe('copy');
  });

  it('keeps recent repositories newest first, without duplicates, at most eight', () => {
    const repo = (name: string) => ({ ...SHOP, name });
    const recent = Array.from({ length: 8 }, (_, i) => repo(`r${i}`));
    const next = withRecent(recent, repo('r3'));
    expect(next.map((r) => r.name)).toEqual(['r3', 'r0', 'r1', 'r2', 'r4', 'r5', 'r6', 'r7']);
    expect(withRecent(recent, repo('new')).map((r) => r.name)).toEqual([
      'new',
      'r0',
      'r1',
      'r2',
      'r3',
      'r4',
      'r5',
      'r6',
    ]);
    expect(sameRepo(SHOP, { ...SHOP })).toBe(true);
    expect(sameRepo(SHOP, null)).toBe(false);
  });
});

// Review Phase 2 plan §3.1 and §3.2 (PR 9): the re-test banner's line, a retargeted session, what Withdraw needs, and
// a step's mark after Update.
describe('re-test and base changes', () => {
  const comparison = {
    testedSha: sha('5c4d3e2'),
    headSha: sha('9b8e7d1'),
    status: 'ahead' as const,
    aheadBy: 2,
    files: ['app/Refunds/Totals.php'],
    truncated: false,
    baseChanged: false,
    retest: ['refunds'],
  };

  it('says how many commits came and how many steps Update re-tests, or that the history changed', () => {
    expect(compareLine(comparison)).toEqual({
      kind: 'ahead',
      commits: 2,
      retest: 1,
      tested: '5c4d3e2',
      head: '9b8e7d1',
    });
    expect(compareLine({ ...comparison, retest: [] })).toMatchObject({ kind: 'ahead', retest: 0 });
    for (const status of ['diverged', 'behind', 'unknown'] as const)
      expect(compareLine({ ...comparison, status, aheadBy: null })).toEqual({
        kind: 'rewritten',
        tested: '5c4d3e2',
        head: '9b8e7d1',
      });
    expect(compareLine({ ...comparison, truncated: true })).toEqual({
      kind: 'rewritten',
      tested: '5c4d3e2',
      head: '9b8e7d1',
    });
  });

  it('knows a retargeted session, but not a superseded one', () => {
    expect(baseChanged(session())).toBe(false);
    expect(baseChanged(session({ currentBaseRef: 'release' }))).toBe(true);
    expect(baseChanged(session({ currentBaseRef: 'release', state: 'superseded' }))).toBe(false);
  });

  it('offers Withdraw after a retarget, for an Approve posted with its record on the current head', () => {
    const approved = {
      id: 'sub1',
      sessionId: 's1',
      verdict: 'approve' as const,
      sha: sha('3f2a1c0'),
      state: 'posted' as const,
      review: { id: '1', url: 'https://github.com/acme/shop/pull/128#r1' },
      record: { kind: 'checkRun' as const, id: '2', url: null },
      comment: { id: '3', url: 'https://github.com/acme/shop/pull/128#c3' },
      error: null,
      at: '2026-10-21T10:00:00.000Z',
      external: null,
      unapproved: null,
    };
    const retargeted = session({ currentBaseRef: 'release', submissions: [approved] });
    expect(canWithdraw(retargeted)).toBe(true);
    expect(canWithdraw({ ...retargeted, currentBaseRef: 'main' })).toBe(false);
    expect(canWithdraw({ ...retargeted, headSha: sha('9b8e7d1') })).toBe(false);
    expect(canWithdraw({ ...retargeted, submissions: [{ ...approved, verdict: 'comment' }] })).toBe(false);
    expect(canWithdraw({ ...retargeted, submissions: [{ ...approved, record: null }] })).toBe(false);
    expect(canWithdraw({ ...retargeted, submissions: [{ ...approved, state: 'partial' }] })).toBe(false);
  });

  it('marks a step carried from an older commit, or to re-test with what it was', () => {
    const previous = { sha: sha('5c4d3e2'), result: 'pass' as const, note: 'Fine' };
    expect(stepMark(step('a'))).toBeNull();
    expect(stepMark(step('a', { result: 'pass', previous }))).toEqual({ kind: 'carried', sha: '5c4d3e2' });
    expect(stepMark(step('a', { retest: true, previous }))).toEqual({
      kind: 'retest',
      was: { result: 'pass', sha: '5c4d3e2', note: 'Fine' },
    });
    expect(stepMark(step('a', { retest: true }))).toEqual({ kind: 'retest', was: null });
  });
});
