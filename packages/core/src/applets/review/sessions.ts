import {
  BUILT_IN_CHECKLIST,
  EXPLORE_STEP_ID,
  PULL_TITLE_MAX,
  REVIEW_LIMITS,
  SESSIONS_LIST_MAX,
  stepCounts,
  stepsForMode,
  SUBMISSIONS_MAX,
  suiteError,
  uniqueStepId,
  type Account,
  type ChecklistChoice,
  type ReviewRole,
  type PullSummary,
  type RepoRef,
  type ReviewSession,
  type ReviewSessionState,
  type ReviewSessionSummary,
  type SessionPatchSchema,
  type StepResult,
  type Verdict,
} from '@suite/contracts';
import type { z } from 'zod';

import type { AppStore, ReviewSessionRow, ReviewSubmissionRow } from '#core/store/types';
import { checkStepsLeftOut, readChecklists } from './checklists';
import { accountFor, requireAccount, sameLogin, type ReviewDeps } from './deps';
import { removeRowFiles } from './evidence/files';
import { checkboxSteps, toSteps, withExtraSteps } from './steps';
import { cut } from './text';

// Review design §3.3 and the plan's §2 items 7 and 8: a session pins the pull request's head as the tested commit and
// snapshots its checklist, so later edits to the file don't change it. A pull request's current session is the latest
// one that isn't superseded (open, or submitted and so signed off at least once); Start over supersedes it. Results are
// the tester's working copy; once posted, GitHub is authoritative. Every change is broadcast, so two windows agree.
// Review Phase 2 plan §3.2 and §3.6: a session also follows the pull request's base (`currentBaseRef`), and starts
// with the pull request's own checkboxes as steps unless `pullSteps` is false. Re-testing is retest.ts's.
// Review Phase 3 plan §3.2.1 and §3.2.3: a session keeps the checklist's steps for its mode (the setting review.mode
// unless given) and counts those it left out; an exploratory session has its charter as its one step, no checkboxes,
// and its timer (explore.ts).

export type SessionChangeReason = 'created' | 'updated' | 'removed' | 'submitted' | 'superseded';
/** What a change to a session may set; updatedAt follows the clock. */
type SessionChange = Omit<Parameters<AppStore['reviewSessions']['update']>[1], 'updatedAt'>;

export interface StartParams {
  repository: RepoRef;
  number: number;
  checklist: ChecklistChoice;
  /** Review Phase 3 plan §3.2.3: whose steps the session keeps; the setting review.mode when not given. */
  mode?: ReviewRole;
  projectId?: string;
  environmentKey?: string;
  restart?: boolean;
  /** Phase 2 plan §3.6: the pull request's checkboxes become steps unless false. */
  pullSteps?: boolean;
}

export interface Sessions {
  list(filter: { repository?: RepoRef; state?: ReviewSessionState }): ReviewSessionSummary[];
  /** The session, its head refreshed from the pull request when an account can read it. */
  get(sessionId: string, signal: AbortSignal): Promise<ReviewSession>;
  remove(sessionId: string): void;
  start(params: StartParams, signal: AbortSignal): Promise<ReviewSession>;
  update(sessionId: string, patch: z.infer<typeof SessionPatchSchema>): ReviewSession;
  setStep(params: { sessionId: string; stepId: string; result: StepResult | null; note?: string }): void;
  /** PullSummary.lastSession for a pull request. */
  lastSession(repository: RepoRef, number: number): PullSummary['lastSession'];
  /** A session that may still change; INVALID_INPUT (data.reason 'superseded') once it was started over. */
  live(sessionId: string): ReviewSessionRow;
  /** The session with its head as the pull request has it now; GitHub's errors are passed on. */
  refreshHead(row: ReviewSessionRow, account: Account, signal: AbortSignal): Promise<ReviewSessionRow>;
  view(row: ReviewSessionRow): ReviewSession;
  /** Stores the change, bumps updatedAt and announces it. */
  changed(row: ReviewSessionRow, patch: SessionChange, reason: SessionChangeReason): ReviewSessionRow;
  /** Broadcasts review.sessions.changed and tells the core's own listeners (onChanged): every change goes through it. */
  announce(sessionId: string, reason: SessionChangeReason): void;
  /** Calls `listener` with every change announce() announces, until the returned function is called. */
  onChanged(listener: (sessionId: string, reason: SessionChangeReason) => void): () => void;
  /**
   * The checklist a new session snapshots at `baseRef` (RV4), and its steps for `mode` with how many it left out;
   * NOT_FOUND for a file checklist gone.
   */
  checklistAt(
    account: Account,
    repository: RepoRef,
    baseRef: string,
    choice: ChecklistChoice,
    mode: ReviewRole,
    signal: AbortSignal,
  ): Promise<Pick<ReviewSessionRow, 'checklist' | 'steps' | 'leftOut'>>;
}

const latestVerdict = (deps: ReviewDeps, sessionId: string): Verdict | null =>
  deps.store.reviewSubmissions.list(sessionId).at(-1)?.submission.verdict ?? null;

/** Every sign-off on the pull request, across its sessions, oldest first, with the session it was posted in. */
export const pullSubmissions = (
  store: Pick<AppStore, 'reviewSessions' | 'reviewSubmissions'>,
  pull: Pick<ReviewSessionRow, 'repository' | 'number'>,
): { session: ReviewSessionRow; stored: ReviewSubmissionRow }[] =>
  store.reviewSessions
    .list({ repository: pull.repository }, SESSIONS_LIST_MAX)
    .filter((session) => session.number === pull.number)
    .flatMap((session) => store.reviewSubmissions.list(session.id).map((stored) => ({ session, stored })))
    .sort((a, b) => a.stored.submission.at.localeCompare(b.stored.submission.at));

export function createSessions(deps: ReviewDeps): Sessions {
  const { store, events } = deps;
  const iso = (): string => deps.now().toISOString();

  const find = (sessionId: string): ReviewSessionRow => {
    const row = store.reviewSessions.get(sessionId);
    if (!row) throw suiteError('NOT_FOUND', `Session ${sessionId} not found`);
    return row;
  };

  const view = (row: ReviewSessionRow): ReviewSession => {
    const results = new Map(store.reviewResults.list(row.id).map((result) => [result.stepId, result]));
    const evidence = new Map<string, number>();
    for (const { stepId } of store.reviewEvidence.list(row.id))
      evidence.set(stepId, (evidence.get(stepId) ?? 0) + 1);
    const captures = new Map<string, number>();
    for (const { stepId } of store.reviewCaptures.summaries(row.id))
      captures.set(stepId, (captures.get(stepId) ?? 0) + 1);
    return {
      id: row.id,
      repository: row.repository,
      number: row.number,
      title: row.title,
      author: row.author,
      mine: row.mine,
      baseRef: row.baseRef,
      currentBaseRef: row.currentBaseRef ?? row.baseRef,
      testedSha: row.testedSha,
      headSha: row.headSha,
      checklist: row.checklist,
      steps: row.steps.map((step) => ({
        id: step.id,
        title: step.title,
        detail: step.detail,
        paths: step.paths,
        addedByTester: step.addedByTester,
        fromPullRequest: step.fromPullRequest ?? false,
        retest: step.retest ?? false,
        previous: step.previous ?? null,
        evidence: evidence.get(step.id) ?? 0,
        // Review Phase 3 plan §3.2.3 and §3.1.6: a step from before roles is for everyone.
        roles: step.roles ?? [],
        captures: captures.get(step.id) ?? 0,
        result: results.get(step.id)?.result ?? null,
        note: results.get(step.id)?.note ?? '',
      })),
      target: row.target,
      environment: row.environment,
      projectId: row.projectId,
      environmentKey: row.environmentKey,
      state: row.state,
      submissions: store.reviewSubmissions
        .list(row.id)
        .map((stored) => stored.submission)
        .slice(-SUBMISSIONS_MAX),
      updatedFrom: row.updatedFrom,
      mode: row.mode,
      explore: row.explore,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  };

  const listeners = new Set<(sessionId: string, reason: SessionChangeReason) => void>();
  const announce: Sessions['announce'] = (sessionId, reason) => {
    events.broadcast('review.sessions.changed', { sessionId, reason });
    for (const listener of listeners) listener(sessionId, reason);
  };

  const changed: Sessions['changed'] = (row, patch, reason) => {
    const change = { ...patch, updatedAt: iso() };
    store.reviewSessions.update(row.id, change);
    const next = { ...row, ...change };
    announce(row.id, reason);
    return next;
  };

  const live = (sessionId: string): ReviewSessionRow => {
    const row = find(sessionId);
    if (row.state === 'superseded')
      throw suiteError('INVALID_INPUT', 'This session was started over', { data: { reason: 'superseded' } });
    return row;
  };

  const refreshHead: Sessions['refreshHead'] = async (row, account, signal) => {
    const pull = await deps.hosting(account.kind).pull(account.id, row.repository, row.number, signal);
    const title = cut(pull.title, PULL_TITLE_MAX);
    // Read again: the session may have changed while GitHub answered.
    const current = find(row.id);
    const base = current.currentBaseRef ?? current.baseRef;
    if (
      current.state === 'superseded' ||
      (pull.headSha === current.headSha && title === current.title && pull.baseRef === base)
    )
      return current;
    return changed(current, { headSha: pull.headSha, title, currentBaseRef: pull.baseRef }, 'updated');
  };

  /** The checklist a new session snapshots, where it came from, and its steps for `mode` (Phase 3 plan §3.2.3). */
  async function checklistAt(
    account: Account,
    repository: RepoRef,
    baseRef: string,
    choice: ChecklistChoice,
    mode: ReviewRole,
    signal: AbortSignal,
  ): Promise<Pick<ReviewSessionRow, 'checklist' | 'steps' | 'leftOut'>> {
    const { base, roles } = await readChecklists(
      deps.hosting(account.kind),
      account.id,
      repository,
      baseRef,
      signal,
    );
    // Phase 3 plan §3.2.1: one step, the charter, which holds the session's screenshots and captures.
    if (choice.kind === 'explore')
      return {
        checklist: {
          kind: 'explore',
          id: null,
          name: 'Exploratory session',
          check: base.check,
          source: null,
        },
        steps: [
          {
            id: EXPLORE_STEP_ID,
            title: cut(choice.charter.split('\n')[0]!.trim(), REVIEW_LIMITS.stepTitle),
            detail: choice.charter,
            paths: [],
            roles: [],
            addedByTester: false,
            extra: false,
          },
        ],
        leftOut: 0,
      };
    if (choice.kind === 'file') {
      const found = base.checklists.find((checklist) => checklist.id === choice.id);
      if (!found) throw suiteError('NOT_FOUND', `Checklist ${choice.id} not found on ${baseRef}`);
      const kept = stepsForMode(found.steps, mode);
      return {
        checklist: { kind: 'file', id: found.id, name: found.name, check: found.check, source: base.source },
        steps: toSteps({ ...found, steps: kept }),
        leftOut: checkStepsLeftOut(found.steps, kept, roles.get(found.id) ?? []),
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
        // Its steps are for everyone.
        steps: toSteps(BUILT_IN_CHECKLIST),
        leftOut: 0,
      };
    const taken = new Set<string>();
    return {
      checklist: { kind: 'adhoc', id: null, name: choice.name, check: base.check, source: null },
      steps: choice.steps.map((title) => ({
        id: uniqueStepId(title, taken),
        title,
        detail: null,
        paths: [],
        addedByTester: true,
        extra: false,
      })),
      leftOut: 0,
    };
  }

  const get: Sessions['get'] = async (sessionId, signal) => {
    let row = find(sessionId);
    const account = accountFor(deps.accounts, row.repository.host);
    if (row.state !== 'superseded' && account) {
      try {
        row = await refreshHead(row, account, signal);
      } catch (error) {
        // Offline or signed out: the session is the tester's working copy, so it still opens.
        deps.logger.debug('Kept the last head seen for a review session', {
          sessionId,
          code: (error as { code?: unknown } | null)?.code,
        });
        row = find(sessionId);
      }
    }
    return view(row);
  };

  return {
    list({ repository, state }) {
      return store.reviewSessions.list({ repository, state }, SESSIONS_LIST_MAX).map((row) => {
        const session = view(row);
        return {
          id: row.id,
          repository: row.repository,
          number: row.number,
          title: row.title,
          testedSha: row.testedSha,
          headSha: row.headSha,
          state: row.state,
          verdict: session.submissions.at(-1)?.verdict ?? null,
          counts: stepCounts(session.steps),
          createdAt: row.createdAt,
          updatedAt: row.updatedAt,
        };
      });
    },

    get,

    remove(sessionId) {
      find(sessionId);
      // Review Phase 2 plan §3.4: the rows go with the session, then their files (the sweep at start takes any left).
      const evidence = store.reviewEvidence.list(sessionId);
      store.reviewSessions.remove(sessionId);
      void removeRowFiles(deps, evidence);
      announce(sessionId, 'removed');
    },

    async start(params, signal) {
      const { repository, number } = params;
      const mode = params.mode ?? store.settings.get()['review.mode'];
      const account = requireAccount(deps.accounts, repository.host);
      if (params.projectId !== undefined && !store.projects.get(params.projectId))
        throw suiteError('NOT_FOUND', `Project ${params.projectId} not found`);
      const existing = store.reviewSessions.current(repository, number);
      if (existing && !params.restart) return get(existing.id, signal);

      const pull = await deps.hosting(account.kind).pull(account.id, repository, number, signal);
      const listed = await checklistAt(account, repository, pull.baseRef, params.checklist, mode, signal);
      const { checklist } = listed;
      const taken = new Set(listed.steps.map((step) => step.id));
      const explore = params.checklist.kind === 'explore' ? params.checklist : null;
      // An exploratory session has its charter alone: no checkboxes from the pull request.
      const pullSteps = params.pullSteps !== false && explore === null;
      const steps = [...listed.steps, ...(pullSteps ? checkboxSteps(pull.body, taken) : [])];
      // Read again after GitHub answered: another start may have made the current session meanwhile.
      const current = store.reviewSessions.current(repository, number);
      if (current && !params.restart) return get(current.id, signal);

      const at = iso();
      const row: ReviewSessionRow = {
        id: deps.newId(),
        repository,
        number,
        title: cut(pull.title, PULL_TITLE_MAX),
        author: pull.author.login,
        mine: sameLogin(pull.author.login, account.login),
        baseRef: pull.baseRef,
        testedSha: pull.headSha,
        headSha: pull.headSha,
        checklist,
        steps,
        target: { kind: 'none' },
        environment: { os: deps.os, browser: null },
        projectId: params.projectId ?? null,
        environmentKey: params.projectId === undefined ? null : (params.environmentKey ?? null),
        state: 'open',
        closedAt: null,
        // Review Phase 2 plan §3.1–§3.3: what PRs 3 and 4 track from here.
        currentBaseRef: null,
        updatedFrom: null,
        notifiedSha: null,
        notifiedBase: null,
        notifiedMerged: false,
        mode,
        leftOut: listed.leftOut,
        explore:
          explore === null
            ? null
            : { charter: explore.charter, minutes: explore.minutes, runningSince: null, elapsedMs: 0 },
        createdAt: at,
        updatedAt: at,
      };
      store.reviewSessions.insert(row, current?.id);
      if (current) announce(current.id, 'superseded');
      announce(row.id, 'created');
      return view(row);
    },

    update(sessionId, patch) {
      const row = live(sessionId);
      const next: SessionChange = {};
      if (patch.target !== undefined) next.target = patch.target;
      if (patch.environment !== undefined) next.environment = { ...row.environment, ...patch.environment };
      if (patch.extraSteps !== undefined) {
        // 2.71.0: a suggestion the tester added keeps only its title until WP 5.16 builds review.steps.suggest.
        next.steps = withExtraSteps(
          row.steps,
          patch.extraSteps.map((extra) => (typeof extra === 'string' ? extra : extra.title)),
        );
        store.reviewResults.retain(
          row.id,
          next.steps.map((step) => step.id),
        );
      }
      return view(changed(row, next, 'updated'));
    },

    setStep({ sessionId, stepId, result, note }) {
      const row = live(sessionId);
      if (!row.steps.some((step) => step.id === stepId))
        throw suiteError('NOT_FOUND', `Step ${stepId} not found`);
      store.reviewResults.set(row.id, stepId, result, note, iso());
      // Phase 2 plan §3.1: set again, a carried or re-test step is tested at this commit now.
      const marked = row.steps.some((step) => step.id === stepId && (step.retest || step.previous));
      const steps = marked
        ? row.steps.map((step) => (step.id === stepId ? { ...step, retest: false, previous: null } : step))
        : undefined;
      changed(row, steps ? { steps } : {}, 'updated');
    },

    lastSession(repository, number) {
      const current = store.reviewSessions.current(repository, number);
      if (!current || current.state === 'superseded') return null;
      return {
        id: current.id,
        testedSha: current.testedSha,
        verdict: latestVerdict(deps, current.id),
        state: current.state,
      };
    },

    live,
    refreshHead,
    view,
    changed,
    announce,
    onChanged(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    checklistAt,
  };
}
