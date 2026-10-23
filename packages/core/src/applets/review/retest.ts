import path from 'node:path';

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

import type { ReviewSessionRow, ReviewStepRow } from '#core/store/types';
import { requireAccount, sameLogin, type ReviewDeps } from './deps';
import type { RawComparison } from './github/api';
import type { Sessions } from './sessions';
import { checkboxSteps, choiceOf, withExtraSteps } from './steps';
import { cut } from './text';

// Review Phase 2 plan §3.1: what changed since the tested commit (review.sessions.compare), and Update
// (review.sessions.updateHead), which starts a new session at the pull request's head carrying what still holds.
//
// Which steps Update re-tests: A step whose `paths` globs match a changed file is re-tested,
// and a step without `paths` keeps its result (Q5). Every step is re-tested when the comparison isn't a clean
// fast-forward with every file listed (a force-push, a 404, 300 files), or when the base changed: then nothing tells
// which results still hold.

/**
 * Whether a repository path matches a step's glob: Node's `path.posix.matchesGlob` (git-style `**`, `*`, `?`, `{a,b}`;
 * POSIX paths whatever the OS). One function, so the matcher can change in one place.
 */
export function matchesGlob(glob: string, file: string): boolean {
  return path.posix.matchesGlob(file, glob);
}

/** A glob marks its step when it matches a changed file, and also when it is negated or the matcher refuses it. */
function marks(glob: string, files: readonly string[]): boolean {
  // Negation would mean "everything but", which a list of changed files can't answer: re-test rather than guess.
  if (glob.startsWith('!')) return true;
  try {
    return files.some((file) => matchesGlob(glob, file));
  } catch {
    return true;
  }
}

/**
 * How many glob-against-file checks one answer may cost. Node compiles a glob on every call (some µs each), and the
 * limits allow 100 steps × 50 globs × 300 files: past this budget, every step with `paths` is re-tested without
 * matching, which is never wrong, only cautious.
 */
const GLOB_CHECKS_MAX = 20_000;

/** The ids of the steps to re-test, in the steps' order. */
export function affectedSteps(
  steps: readonly Pick<ReviewChecklistStep, 'id' | 'paths'>[],
  comparison: Pick<RawComparison, 'status' | 'files' | 'truncated'>,
  baseChanged: boolean,
): string[] {
  const clean =
    !baseChanged &&
    !comparison.truncated &&
    (comparison.status === 'ahead' || comparison.status === 'identical');
  if (!clean) return steps.map((step) => step.id);
  const checks = steps.reduce((sum, step) => sum + step.paths.length, 0) * comparison.files.length;
  const affected =
    checks > GLOB_CHECKS_MAX
      ? (step: Pick<ReviewChecklistStep, 'paths'>) => step.paths.length > 0
      : (step: Pick<ReviewChecklistStep, 'paths'>) =>
          step.paths.some((glob) => marks(glob, comparison.files));
  return steps.filter(affected).map((step) => step.id);
}

/** Comparisons kept in memory: two fixed commits always compare the same. */
const COMPARISONS_MAX = 50;

const IDENTICAL: RawComparison = { status: 'identical', aheadBy: 0, files: [], truncated: false };

/** A result Update keeps for the new session. */
interface Carried {
  stepId: string;
  result: StepResult;
  note: string;
}

export interface Retest {
  compare(sessionId: string, signal: AbortSignal): Promise<SessionComparison>;
  updateHead(sessionId: string, signal: AbortSignal): Promise<ReviewSession>;
}

export function createRetest(deps: ReviewDeps, sessions: Sessions): Retest {
  const { store, events, github } = deps;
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
    const found = await github.compare(account.id, repository, from, to, signal);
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
    const extras = old.steps.filter((step) => step.extra).map((step) => step.title);
    const fresh = withExtraSteps([...listed, ...fromPull], extras);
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

  return {
    async compare(sessionId, signal) {
      const live = sessions.live(sessionId);
      const account = requireAccount(deps.accounts, live.repository.host);
      const row = await sessions.refreshHead(live, account, signal);
      const session = sessions.view(row);
      const comparison = await compareCommits(account, row.repository, row.testedSha, row.headSha, signal);
      const baseChanged = session.currentBaseRef !== session.baseRef;
      return {
        testedSha: row.testedSha,
        headSha: row.headSha,
        ...comparison,
        baseChanged,
        retest: affectedSteps(session.steps, comparison, baseChanged),
      };
    },

    async updateHead(sessionId, signal) {
      const row = sessions.live(sessionId);
      const account = requireAccount(deps.accounts, row.repository.host);
      const pull = await github.pull(account.id, row.repository, row.number, signal);
      if (pull.headSha === row.testedSha && pull.baseRef === row.baseRef)
        throw suiteError('INVALID_INPUT', 'The pull request has no new commits since you tested it', {
          data: { reason: 'headUnchanged' },
        });
      const comparison = await compareCommits(account, row.repository, row.testedSha, pull.headSha, signal);
      const baseChanged = pull.baseRef !== row.baseRef;
      const listed = await sessions.checklistAt(account, row.repository, pull.baseRef, choiceOf(row), signal);
      const { steps, carried } = carry(row, listed.steps, pull.body, comparison, baseChanged);

      // Read again after GitHub answered: another window may have updated or started over meanwhile.
      const current = sessions.live(row.id);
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
        checklist: listed.checklist,
        steps,
        state: 'open',
        currentBaseRef: null,
        updatedFrom: { sessionId: current.id, sha: current.testedSha, comparison: comparison.status },
        createdAt: at,
        updatedAt: at,
      };
      // The old session is superseded and its evidence moves, in one write.
      store.reviewSessions.insert(next, current.id);
      for (const kept of carried) store.reviewResults.set(next.id, kept.stepId, kept.result, kept.note, at);
      events.broadcast('review.sessions.changed', { sessionId: current.id, reason: 'superseded' });
      events.broadcast('review.sessions.changed', { sessionId: next.id, reason: 'created' });
      return sessions.view(next);
    },
  };
}
