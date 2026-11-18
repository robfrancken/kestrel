import {
  BUILT_IN_CHECKLIST,
  EXPLORE_STEP_ID,
  pullCheckboxes,
  stepCounts,
  stepsForMode,
  suiteError,
  uniqueStepId,
  type ChecklistChoice,
  type ExtraStep,
  type PullSummary,
  type RepoRef,
  type ReviewCapture,
  type ReviewChecklist,
  type ReviewEvidence,
  type ReviewNote,
  type ReviewRole,
  type ReviewSession,
  type ReviewSessionSummary,
  type ReviewStep,
  type Verdict,
} from '@suite/contracts';

import type { MockState } from '#mock-core/runtime/state';
import type { MockPull } from '#mock-core/fixtures/review';
import { baseChecklists, pull } from './github';

// Review sessions in the mock (review design §3.3): in memory, like the GitHub they test against. A session's head and
// base are refreshed from the pull request whenever it is read, so a push shows as headMoved and a retarget as
// baseChanged (Phase 2), and each step's evidence count from the evidence kept with it.

export const MOCK_OS = 'macOS 26';

export interface MockReview {
  sessions: Map<string, ReviewSession>;
  /** The last preview of each session: what review.submit.post compares its hash with. */
  previews: Map<string, { hash: string; verdict: Verdict; summary: string; at: number }>;
  /** Review Phase 2 plan §3.2: the last withdrawal preview of each session, by its hash. */
  withdrawals: Map<string, string>;
  /** Review Phase 2 plan §3.4: screenshots with their base64 bytes, by id. */
  evidence: Map<string, { evidence: ReviewEvidence; data: string }>;
  /** Review Phase 3 plan §3.1.6: the review window's captures, by id. */
  captures: Map<string, ReviewCapture>;
  /** Review Phase 3 plan §3.2.1: exploratory notes, by id; and each session's last wrap-up preview hash. */
  notes: Map<string, ReviewNote>;
  wrapUps: Map<string, { hash: string; summary: string; at: number }>;
}

const stores = new WeakMap<MockState, MockReview>();

export function mockReview(mock: MockState): MockReview {
  let review = stores.get(mock);
  if (!review) {
    review = {
      sessions: new Map(),
      previews: new Map(),
      withdrawals: new Map(),
      evidence: new Map(),
      captures: new Map(),
      notes: new Map(),
      wrapUps: new Map(),
    };
    stores.set(mock, review);
  }
  return review;
}

export const sameRepo = (a: RepoRef, b: RepoRef): boolean =>
  a.host === b.host && a.owner === b.owner && a.name === b.name;

/** The session, with its head and base as the pull request has them now. NOT_FOUND for an unknown id. */
export function session(mock: MockState, sessionId: string): ReviewSession {
  const found = mockReview(mock).sessions.get(sessionId);
  if (!found) throw suiteError('NOT_FOUND', `Session ${sessionId} not found`);
  if (found.state !== 'superseded') {
    const now = pull(mock, found.repository, found.number);
    found.headSha = now.headSha;
    found.currentBaseRef = now.baseRef;
  }
  const counts = new Map<string, number>();
  for (const { evidence } of mockReview(mock).evidence.values())
    if (evidence.sessionId === found.id) counts.set(evidence.stepId, (counts.get(evidence.stepId) ?? 0) + 1);
  for (const step of found.steps) step.evidence = counts.get(step.id) ?? 0;
  const captures = new Map<string, number>();
  for (const capture of mockReview(mock).captures.values())
    if (capture.sessionId === found.id) captures.set(capture.stepId, (captures.get(capture.stepId) ?? 0) + 1);
  for (const step of found.steps) step.captures = captures.get(step.id) ?? 0;
  return found;
}

/** A session that may still change: not superseded. */
export function liveSession(mock: MockState, sessionId: string): ReviewSession {
  const found = session(mock, sessionId);
  if (found.state === 'superseded')
    throw suiteError('INVALID_INPUT', 'This session was started over', { data: { reason: 'superseded' } });
  return found;
}

/** The pull request's current session (open or submitted), if any. */
export function currentSession(
  mock: MockState,
  repository: RepoRef,
  number: number,
): ReviewSession | undefined {
  return [...mockReview(mock).sessions.values()]
    .filter((s) => s.state !== 'superseded' && s.number === number && sameRepo(s.repository, repository))
    .at(-1);
}

export function summary(s: ReviewSession): ReviewSessionSummary {
  return {
    id: s.id,
    repository: s.repository,
    number: s.number,
    title: s.title,
    testedSha: s.testedSha,
    headSha: s.headSha,
    state: s.state,
    verdict: s.submissions.at(-1)?.verdict ?? null,
    counts: stepCounts(s.steps),
    createdAt: s.createdAt,
    updatedAt: s.updatedAt,
  };
}

/** PullSummary.lastSession for a pull request. */
export function lastSession(
  mock: MockState,
  repository: RepoRef,
  number: number,
): PullSummary['lastSession'] {
  const current = currentSession(mock, repository, number);
  if (!current || current.state === 'superseded') return null;
  return {
    id: current.id,
    testedSha: current.testedSha,
    verdict: current.submissions.at(-1)?.verdict ?? null,
    state: current.state,
  };
}

/** Review Phase 2 plan §6.1: what a new step starts with. */
export const FRESH_STEP = {
  fromPullRequest: false,
  retest: false,
  previous: null,
  evidence: 0,
  captures: 0,
  result: null,
  note: '',
} as const satisfies Partial<ReviewStep>;

const toSteps = (checklist: ReviewChecklist): ReviewStep[] =>
  checklist.steps.map((step) => ({ ...step, ...FRESH_STEP, addedByTester: false }));

/** Phase 2 plan §3.6: the pull request's checkboxes as steps, ids `pr-<slug>`, after the checklist's. */
export function checkboxSteps(body: string, taken: Set<string>): ReviewStep[] {
  return pullCheckboxes(body).map((title) => ({
    ...FRESH_STEP,
    id: uniqueStepId(`pr ${title}`, taken),
    title,
    detail: null,
    paths: [],
    roles: [],
    addedByTester: false,
    fromPullRequest: true,
  }));
}

/** The checklist a new session snapshots, and where it came from. */
function chosenChecklist(
  mock: MockState,
  repository: RepoRef,
  baseRef: string,
  choice: ChecklistChoice,
): { checklist: ReviewSession['checklist']; steps: ReviewStep[] } {
  const base = baseChecklists(mock, repository, baseRef);
  // Review Phase 3 plan §3.2.1: one step, the charter, which holds the session's screenshots and captures.
  if (choice.kind === 'explore')
    return {
      checklist: { kind: 'explore', id: null, name: 'Exploratory session', check: base.check, source: null },
      steps: [
        {
          ...FRESH_STEP,
          id: EXPLORE_STEP_ID,
          title: choice.charter.split('\n')[0]!.slice(0, 200),
          detail: choice.charter,
          paths: [],
          roles: [],
          addedByTester: false,
        },
      ],
    };
  if (choice.kind === 'file') {
    const found = base.checklists.find((c) => c.id === choice.id);
    if (!found) throw suiteError('NOT_FOUND', `Checklist ${choice.id} not found on ${baseRef}`);
    return {
      checklist: { kind: 'file', id: found.id, name: found.name, check: found.check, source: base.source },
      steps: toSteps(found),
    };
  }
  if (choice.kind === 'builtIn')
    return {
      checklist: {
        kind: 'builtIn',
        id: null,
        name: BUILT_IN_CHECKLIST.name,
        check: base.check,
        source: null,
      },
      steps: toSteps(BUILT_IN_CHECKLIST),
    };
  const taken = new Set<string>();
  return {
    checklist: { kind: 'adhoc', id: null, name: choice.name, check: base.check, source: null },
    steps: choice.steps.map((title) => ({
      ...FRESH_STEP,
      id: uniqueStepId(title, taken),
      title,
      detail: null,
      paths: [],
      roles: [],
      addedByTester: true,
    })),
  };
}

/** Review Phase 3 plan §3.2.3: how many checklist steps a session's mode left out, for the partialChecklist warning. */
export const leftOut = new WeakMap<ReviewSession, number>();

/**
 * How many of a session's steps are its checklist's and the pull request's (they come first); the tester's extra steps
 * follow.
 */
const checklistSizes = new WeakMap<ReviewSession, number>();

/** The tester's extra steps' titles, which Update copies. */
export const extraTitles = (s: ReviewSession): string[] =>
  s.steps.slice(checklistSizes.get(s) ?? s.steps.length).map((step) => step.title);

export interface StartOptions {
  repository: RepoRef;
  number: number;
  checklist: ChecklistChoice;
  login: string;
  projectId: string | null;
  environmentKey: string | null;
  /** Phase 2 plan §3.6: the pull request's checkboxes as steps (default true). */
  pullSteps?: boolean;
  /** Phase 3 plan §3.2.3: whose steps the session keeps (default qa). */
  mode?: ReviewRole;
}

export function newSession(
  mock: MockState,
  options: StartOptions,
  at: MockPull = pull(mock, options.repository, options.number),
): ReviewSession {
  const chosen = chosenChecklist(mock, options.repository, at.baseRef, options.checklist);
  const { checklist } = chosen;
  const mode = options.mode ?? 'qa';
  const kept = stepsForMode(chosen.steps, mode);
  const taken = new Set(kept.map((step) => step.id));
  const explore = options.checklist.kind === 'explore' ? options.checklist : null;
  const steps = [
    ...kept,
    ...(options.pullSteps === false || explore !== null ? [] : checkboxSteps(at.body, taken)),
  ];
  const now = mock.iso();
  const session: ReviewSession = {
    id: mock.id(),
    repository: options.repository,
    number: at.number,
    title: at.title,
    author: at.author.login,
    mine: at.author.login === options.login,
    baseRef: at.baseRef,
    currentBaseRef: at.baseRef,
    testedSha: at.headSha,
    headSha: at.headSha,
    checklist,
    steps,
    target: { kind: 'none' },
    environment: { os: MOCK_OS, browser: null },
    projectId: options.projectId,
    environmentKey: options.environmentKey,
    state: 'open',
    submissions: [],
    updatedFrom: null,
    mode,
    explore:
      explore === null
        ? null
        : { charter: explore.charter, minutes: explore.minutes, runningSince: null, elapsedMs: 0 },
    createdAt: now,
    updatedAt: now,
  };
  checklistSizes.set(session, steps.length);
  leftOut.set(session, chosen.steps.length - kept.length);
  return session;
}

/**
 * The tester's extra steps, after the checklist's: ids `added-<slug>`, results kept for titles that stay. A suggestion
 * the tester added (plan §3.2.4) keeps its detail and is marked `suggested`.
 */
export function withExtraSteps(s: ReviewSession, extras: readonly ExtraStep[]): ReviewStep[] {
  const size = checklistSizes.get(s) ?? s.steps.length;
  const own = s.steps.slice(0, size);
  const previous = new Map(s.steps.slice(size).map((step) => [step.id, step]));
  const taken = new Set(own.map((step) => step.id));
  const added = extras.map((extra): ReviewStep => {
    const title = typeof extra === 'string' ? extra : extra.title;
    const id = uniqueStepId(`added ${title}`, taken);
    const step: ReviewStep = {
      ...FRESH_STEP,
      ...(previous.get(id) ?? {}),
      id,
      title,
      detail: typeof extra === 'string' ? null : extra.detail,
      paths: [],
      roles: [],
      addedByTester: true,
    };
    if (typeof extra === 'string') delete step.suggested;
    else step.suggested = true;
    return step;
  });
  return [...own, ...added];
}

export function touch(
  mock: MockState,
  s: ReviewSession,
  reason: 'created' | 'updated' | 'submitted' | 'superseded',
): void {
  s.updatedAt = mock.iso();
  mock.events.broadcast('review.sessions.changed', { sessionId: s.id, reason });
}
