import {
  COMPARE_FILES_MAX,
  suiteError,
  type ChecklistChoice,
  type ReviewSession,
  type ReviewStep,
  type SessionComparison,
} from '@suite/contracts';

import type { MockState } from '#mock-core/runtime/state';
import { repo } from './github';
import { extraTitles, liveSession, mockReview, newSession, touch, withExtraSteps } from './sessions';

// Re-testing on new commits in the mock (review Phase 2 plan §3.1): the fixtures' comparisons stand in for GitHub's
// compare. Answered steps whose `paths` match a changed file are re-tested; when the comparison isn't a clean
// fast-forward with every file listed, or the base changed, every answered step is. The core does the same with its own
// glob matcher (WP 14.9, core's glob.ts).

/** A glob as the step's `paths` write it: `**` any depth, `*` and `?` within a segment, `{a,b}` alternatives. */
function globRegExp(glob: string): RegExp {
  const escape = (text: string) => text.replace(/[.+^$()|[\]\\]/g, '\\$&');
  let out = '';
  for (let i = 0; i < glob.length; i++) {
    const char = glob[i]!;
    if (char === '*' && glob[i + 1] === '*') {
      const slash = glob[i + 2] === '/';
      out += slash ? '(?:[^/]*/)*' : '.*';
      i += slash ? 2 : 1;
    } else if (char === '*') out += '[^/]*';
    else if (char === '?') out += '[^/]';
    else if (char === '{' && glob.indexOf('}', i) !== -1) {
      const end = glob.indexOf('}', i);
      out += `(?:${glob
        .slice(i + 1, end)
        .split(',')
        .map((part) => escape(part).replace(/\*/g, '[^/]*'))
        .join('|')})`;
      i = end;
    } else out += escape(char);
  }
  return new RegExp(`^${out}$`);
}

/** The answered steps to re-test, by id. A negated glob (`!x`) isn't supported, so it marks its step. */
function affected(steps: readonly ReviewStep[], comparison: Omit<SessionComparison, 'retest'>): string[] {
  const clean =
    comparison.status === 'identical' || (comparison.status === 'ahead' && comparison.files.length > 0);
  const all = comparison.baseChanged || comparison.truncated || !clean;
  return steps
    .filter(
      (step) =>
        step.result !== null &&
        (all ||
          step.paths.some(
            (glob) => glob.startsWith('!') || comparison.files.some((file) => globRegExp(glob).test(file)),
          )),
    )
    .map((step) => step.id);
}

/** review.sessions.compare: what changed since the tested commit, and what Update would re-test. */
export function compareSession(mock: MockState, sessionId: string): SessionComparison {
  const s = liveSession(mock, sessionId);
  const baseChanged = s.currentBaseRef !== s.baseRef;
  const found =
    s.testedSha === s.headSha
      ? { status: 'identical' as const, aheadBy: 0, files: [] }
      : repo(mock, s.repository).compares?.[`${s.testedSha}...${s.headSha}`];
  const files = (found?.files ?? []).slice(0, COMPARE_FILES_MAX);
  const comparison = {
    testedSha: s.testedSha,
    headSha: s.headSha,
    status: found?.status ?? ('unknown' as const),
    aheadBy: found?.aheadBy ?? null,
    files,
    truncated: (found?.files.length ?? 0) >= COMPARE_FILES_MAX,
    baseChanged,
  };
  return { ...comparison, retest: affected(s.steps, comparison) };
}

/** The checklist the old session chose, so Update reads it again from the base (RV4). */
function choiceOf(s: ReviewSession): ChecklistChoice {
  if (s.checklist.kind === 'file') return { kind: 'file', id: s.checklist.id! };
  if (s.checklist.kind === 'builtIn') return { kind: 'builtIn' };
  const titles = s.steps.filter((step) => step.addedByTester).map((step) => step.title);
  const own = titles.slice(0, titles.length - extraTitles(s).length);
  return { kind: 'adhoc', name: s.checklist.name, steps: own };
}

/**
 * review.sessions.updateHead: a new session at the head, its checklist read again, the results of untouched steps
 * carried and the rest marked to re-test, the old session superseded and its evidence moved.
 */
export function updateHead(mock: MockState, sessionId: string, login: string): ReviewSession {
  const old = liveSession(mock, sessionId);
  const comparison = compareSession(mock, sessionId);
  if (comparison.status === 'identical' && !comparison.baseChanged)
    throw suiteError('INVALID_INPUT', 'The pull request has no new commits since you tested it', {
      data: { reason: 'headUnchanged' },
    });
  const retest = new Set(comparison.retest);
  const next = newSession(mock, {
    repository: old.repository,
    number: old.number,
    checklist: choiceOf(old),
    login,
    projectId: old.projectId,
    environmentKey: old.environmentKey,
    pullSteps: old.steps.some((step) => step.fromPullRequest),
  });
  next.steps = withExtraSteps(next, extraTitles(old));
  const before = new Map(old.steps.map((step) => [step.id, step]));
  for (const step of next.steps) {
    const was = before.get(step.id);
    if (!was || was.result === null) continue;
    step.previous = { sha: old.testedSha, result: was.result, note: was.note };
    if (retest.has(step.id) || was.title !== step.title) step.retest = true;
    else {
      step.result = was.result;
      step.note = was.note;
    }
  }
  next.target = old.target;
  next.environment = { ...old.environment };
  next.updatedFrom = { sessionId: old.id, sha: old.testedSha, comparison: comparison.status };
  old.state = 'superseded';
  touch(mock, old, 'superseded');
  const review = mockReview(mock);
  for (const kept of review.evidence.values())
    if (kept.evidence.sessionId === old.id) kept.evidence.sessionId = next.id;
  review.sessions.set(next.id, next);
  review.previews.delete(old.id);
  review.withdrawals.delete(old.id);
  touch(mock, next, 'created');
  return next;
}
