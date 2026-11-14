import {
  PULL_TITLE_MAX,
  suiteError,
  type Account,
  type RepoRef,
  type ReviewChecklistStep,
  type ReviewSession,
  type SessionComparison,
  type StepResult,
} from '@suite/contracts';

import type { ReviewResultRow, ReviewSessionRow, ReviewStepRow } from '#core/store/types';
import { requireAccount, sameLogin, type ReviewDeps } from './deps';
import type { RawComparison } from './hosting/api';
import { compileGlob } from './glob';
import type { Sessions } from './sessions';
import { checkboxSteps, choiceOf, extraStepsOf, withExtraSteps } from './steps';
import { cut } from './text';

// Review Phase 2 plan §3.1: what changed since the tested commit (review.sessions.compare), and Update
// (review.sessions.updateHead), which starts a new session at the pull request's head carrying what still holds.
//
// Which steps Update re-tests: A step whose `paths` globs match a changed file is re-tested,
// and a step without `paths` keeps its result (Q5). Every step is re-tested when the comparison isn't a clean
// fast-forward with every file listed (a force-push, a 404, 300 files, none at all), or when the base changed: then
// nothing tells which results still hold.

/**
 * How much matching one answer may cost: the sum of the globs' sizes times the sum of the changed files' lengths (each
 * plus one), which bounds the comparisons (glob.ts), about 100 ms at worst. Past it, every step with `paths` is
 * re-tested without matching, which is never wrong, only cautious.
 */
const GLOB_WORK_MAX = 20_000_000;

/** The ids of the steps to re-test, in the steps' order. */
export function affectedSteps(
  steps: readonly Pick<ReviewChecklistStep, 'id' | 'paths'>[],
  comparison: Pick<RawComparison, 'status' | 'files' | 'truncated'>,
  baseChanged: boolean,
): string[] {
  const { files } = comparison;
  // New commits with no file listed tell nothing about what they changed (security review of #301).
  const clean =
    !baseChanged &&
    !comparison.truncated &&
    (comparison.status === 'identical' || (comparison.status === 'ahead' && files.length > 0));
  if (!clean) return steps.map((step) => step.id);
  const globs = steps.map((step) => step.paths.map(compileGlob));
  const size = globs.flat().reduce((sum, glob) => sum + (glob?.size ?? 0), 0);
  const length = files.reduce((sum, file) => sum + file.length + 1, 0);
  // A glob the matcher doesn't take (null) marks its step.
  const affected = (index: number): boolean =>
    size * length > GLOB_WORK_MAX
      ? steps[index]!.paths.length > 0
      : globs[index]!.some((glob) => glob === null || files.some((file) => glob.matches(file)));
  return steps.filter((_, index) => affected(index)).map((step) => step.id);
}

/** Comparisons kept in memory: two fixed commits always compare the same. */
const COMPARISONS_MAX = 50;

const IDENTICAL: RawComparison = { status: 'identical', aheadBy: 0, files: [], truncated: false };

/** A result Update keeps for the new session. */
type Carried = Omit<ReviewResultRow, 'updatedAt'> & { result: StepResult };

export interface Retest {
  compare(sessionId: string, signal: AbortSignal): Promise<SessionComparison>;
  updateHead(sessionId: string, signal: AbortSignal): Promise<ReviewSession>;
}

export function createRetest(deps: ReviewDeps, sessions: Sessions): Retest {
  const { store } = deps;
  const comparisons = new Map<string, RawComparison>();

  /** GitHub's comparison of two commits, from memory when it was asked before (at most COMPARISONS_MAX kept). */
  async function compareCommits(
    account: Account,
    repository: RepoRef,
    from: string,
    to: string,
    signal: AbortSignal,
  ): Promise<RawComparison> {
    if (from === to) return IDENTICAL;
    const key = `${account.id} ${repository.host}/${repository.owner}/${repository.name} ${from}...${to}`;
    const kept = comparisons.get(key);
    if (kept) {
      comparisons.delete(key);
      comparisons.set(key, kept);
      return kept;
    }
    const found = await deps.hosting(account.kind).compare(account.id, repository, from, to, signal);
    comparisons.set(key, found);
    const [oldest] = comparisons.keys();
    if (comparisons.size > COMPARISONS_MAX && oldest !== undefined) comparisons.delete(oldest);
    return found;
  }

  /**
   * The new session's steps: the checklist read again at `baseRef`, the pull request's checkboxes again when the old
   * session had them, then the tester's own. A step that had a result keeps it unless it is to be re-tested (its
   * `paths`, a comparison that isn't clean, a new base, or a new title for the same id); either way `previous` says
   * what it was at the older commit.
   */
  function carry(
    old: ReviewSessionRow,
    listed: readonly ReviewStepRow[],
    body: string,
    comparison: RawComparison,
    baseChanged: boolean,
  ): {
    steps: ReviewStepRow[];
    carried: Carried[];
  } {
    const taken = new Set(listed.map((step) => step.id));
    const fromPull = old.steps.some((step) => step.fromPullRequest) ? checkboxSteps(body, taken) : [];
    const fresh = withExtraSteps([...listed, ...fromPull], extraStepsOf(old.steps));
    const retest = new Set(affectedSteps(fresh, comparison, baseChanged));
    const before = new Map(old.steps.map((step) => [step.id, step]));
    const results = new Map(store.reviewResults.list(old.id).map((result) => [result.stepId, result]));
    const carried: Carried[] = [];
    const steps = fresh.map((step): ReviewStepRow => {
      const was = before.get(step.id);
      const result = results.get(step.id);
      if (!was || !result || result.result === null) return step;
      const previous = { sha: old.testedSha, result: result.result, note: result.note };
      if (retest.has(step.id) || was.title !== step.title) return { ...step, retest: true, previous };
      carried.push({ stepId: step.id, result: result.result, note: result.note });
      return { ...step, previous };
    });
    return { steps, carried };
  }

  /** Review Phase 3 plan §3.2.1: an exploratory session has no steps to carry, so it is started over instead. */
  const updatable = (row: ReviewSessionRow): ReviewSessionRow => {
    if (row.explore !== null)
      throw suiteError('INVALID_INPUT', 'An exploratory session is started over, not updated', {
        data: { reason: 'exploratory' },
      });
    return row;
  };

  /** The pull request as GitHub has it, what changed since the tested commit, and the checklist at its base now. */
  async function plan(row: ReviewSessionRow, account: Account, signal: AbortSignal) {
    const pull = await deps.hosting(account.kind).pull(account.id, row.repository, row.number, signal);
    const comparison = await compareCommits(account, row.repository, row.testedSha, pull.headSha, signal);
    const listed = await sessions.checklistAt(
      account,
      row.repository,
      pull.baseRef,
      choiceOf(row),
      row.mode,
      signal,
    );
    return { pull, comparison, baseChanged: pull.baseRef !== row.baseRef, listed };
  }

  return {
    // The steps Update would mark, worked out as Update does, so the banner's count is what Update does (§3.1).
    async compare(sessionId, signal) {
      const live = updatable(sessions.live(sessionId));
      const account = requireAccount(deps.accounts, live.repository.host);
      const row = await sessions.refreshHead(live, account, signal);
      const { pull, comparison, baseChanged, listed } = await plan(row, account, signal);
      const { steps } = carry(sessions.live(row.id), listed.steps, pull.body, comparison, baseChanged);
      return {
        testedSha: row.testedSha,
        headSha: pull.headSha,
        ...comparison,
        baseChanged,
        retest: steps.filter((step) => step.retest).map((step) => step.id),
      };
    },

    async updateHead(sessionId, signal) {
      const row = updatable(sessions.live(sessionId));
      const account = requireAccount(deps.accounts, row.repository.host);
      const { pull, comparison, baseChanged, listed } = await plan(row, account, signal);
      if (pull.headSha === row.testedSha && !baseChanged)
        throw suiteError('INVALID_INPUT', 'The pull request has no new commits since you tested it', {
          data: { reason: 'headUnchanged' },
        });

      // Read again after GitHub answered, and carry from that: another window may have set a result meanwhile, or
      // updated or started over (then live refuses).
      const current = sessions.live(row.id);
      const { steps, carried } = carry(current, listed.steps, pull.body, comparison, baseChanged);
      const at = deps.now().toISOString();
      const next: ReviewSessionRow = {
        ...current,
        id: deps.newId(),
        title: cut(pull.title, PULL_TITLE_MAX),
        author: pull.author.login,
        mine: sameLogin(pull.author.login, account.login),
        baseRef: pull.baseRef,
        testedSha: pull.headSha,
        headSha: pull.headSha,
        // An image was built from the old head (2.74.0, review Phase 3 plan §3.5): the new head's is offered instead.
        ...(current.target.kind === 'image' ? { target: { kind: 'none' as const } } : {}),
        checklist: listed.checklist,
        steps,
        leftOut: listed.leftOut,
        state: 'open',
        currentBaseRef: null,
        updatedFrom: { sessionId: current.id, sha: current.testedSha, comparison: comparison.status },
        createdAt: at,
        updatedAt: at,
      };
      // The old session is superseded, its evidence moves and the carried results are stored, in one write.
      store.reviewSessions.insert(
        next,
        current.id,
        carried.map((kept) => ({ ...kept, updatedAt: at })),
      );
      sessions.announce(current.id, 'superseded');
      sessions.announce(next.id, 'created');
      return sessions.view(next);
    },
  };
}
