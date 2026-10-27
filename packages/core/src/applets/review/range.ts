import {
  RANGE_COMMITS_MAX,
  type ApprovalRange,
  type ApprovalReason,
  type ReleaseGateState,
} from '@suite/contracts';

import type { RawCommit, RawCommitPull } from './hosting/api';
import { shortSha } from './markdown';
import { counted } from './text';

// Review Phase 3 plan §3.4 (PR 5, REVIEW-23): the gate across a range, as the pure steps approvals.ts runs between its
// reads: the first-parent walk from the deployed commit D back to the commit live on the environment, the pull request
// each commit came from (or none: a direct push), and the range's answer from each pull request's verdict. It fails
// safe: a walk that doesn't reach the live commit is null (rangeTooLarge), and only a range where every pull request is
// approved and no commit came from none is approved.

/** Reads and verdicts in flight at once. */
export const IN_FLIGHT = 8;

/**
 * The first-parent commits after `since` up to `d`, newest first; null when the walk doesn't reach `since` within
 * RANGE_COMMITS_MAX commits of those read: a long range, a step back to an older commit, a rewritten history.
 */
export function firstParents(commits: readonly RawCommit[], d: string, since: string): string[] | null {
  const read = new Map(commits.map((commit) => [commit.sha, commit]));
  const chain: string[] = [];
  for (let at: string | undefined = d; at !== since;) {
    const commit: RawCommit | undefined = at === undefined ? undefined : read.get(at);
    if (commit === undefined || chain.length === RANGE_COMMITS_MAX) return null;
    chain.push(commit.sha);
    at = commit.parents[0];
  }
  return chain;
}

/**
 * The pull request a first-parent commit `c` came from: one merged into `branch` (any branch without one) whose merge
 * or squash commit is `c`, else one that contains it (a rebase merge). Undefined for a direct push.
 */
export function pullOf(
  pulls: readonly RawCommitPull[],
  c: string,
  branch: string | null,
): RawCommitPull | undefined {
  const into = pulls.filter((p) => p.merged && (branch === null || p.baseRef === branch));
  return into.find((p) => p.mergeSha === c) ?? into[0];
}

/**
 * `task` over `items`, at most `limit` at a time, the results in the items' order. The first failure stops them all:
 * no worker starts another item, and the signal each task was given aborts, so reads in flight end too (security
 * review of #356). A task may also end the run early by throwing.
 */
export async function mapLimited<T, R>(
  items: readonly T[],
  limit: number,
  task: (item: T, signal: AbortSignal) => Promise<R>,
  signal: AbortSignal,
): Promise<R[]> {
  const stop = new AbortController();
  const shared = AbortSignal.any([signal, stop.signal]);
  const results: R[] = [];
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length && !shared.aborted) {
      const index = next++;
      try {
        results[index] = await task(items[index]!, shared);
      } catch (error) {
        stop.abort();
        throw error;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/** Most severe first: a range is as bad as its worst pull request. */
const SEVERITY: readonly ReleaseGateState[] = [
  'unknown',
  'changesRequested',
  'stale',
  'pending',
  'none',
  'approved',
];

const STATE_TEXT: Record<ReleaseGateState, string> = {
  unknown: 'unknown',
  changesRequested: 'changes requested',
  stale: 'stale',
  pending: 'pending',
  none: 'not found',
  approved: 'approved',
};

const REASON_TEXT: Partial<Record<ApprovalReason, string>> = {
  noApproval: 'no approving review',
  headMoved: 'new commits since the approval',
  baseChanged: 'signed off for another base',
  unreachable: "couldn't be read",
  noAppIdentity: "this App's check runs can't be told from others'",
};

/**
 * The range's answer from its pull requests' verdicts (newest first) and its commits from no pull request:
 * `approved` only when every pull request is and there is no such commit; otherwise the most severe state, a commit
 * from no pull request counting as `pending` (unreviewedCommits). One line: "4 pull requests since 3f2a1c0: 3
 * approved, #131 pending (no approving review)".
 */
export function rangeAnswer(
  since: string,
  pulls: ApprovalRange['pulls'],
  unreviewed: number,
): { state: ReleaseGateState; reason: ApprovalReason | null; summary: string; range: ApprovalRange } {
  const states = [...pulls.map((p) => p.state), ...(unreviewed > 0 ? (['pending'] as const) : [])];
  const state = SEVERITY.find((severity) => states.includes(severity)) ?? 'unknown';
  const reason =
    state === 'pending' && unreviewed > 0
      ? 'unreviewedCommits'
      : (pulls.find((p) => p.state === state)?.reason ?? null);
  const approved = pulls.filter((p) => p.state === 'approved').length;
  const parts =
    state === 'approved'
      ? ['all approved']
      : [
          ...(approved > 0 ? [`${approved} approved`] : []),
          ...pulls
            .filter((p) => p.state !== 'approved')
            .map((p) => {
              const why = p.reason === null ? undefined : REASON_TEXT[p.reason];
              return `#${p.number} ${STATE_TEXT[p.state]}${why === undefined ? '' : ` (${why})`}`;
            }),
          ...(unreviewed > 0 ? [`${counted(unreviewed, 'commit')} from no pull request`] : []),
        ];
  return {
    state,
    reason,
    summary: `${counted(pulls.length, 'pull request')} since ${shortSha(since)}: ${parts.join(', ')}`,
    range: { since, pulls, unreviewed, truncated: false },
  };
}
