import { GitRefNameSchema, type ApprovalStatus } from '@suite/contracts';

import { sameLogin } from './deps';
import type { RawCheckRun, RawCommitPull, RawReview, RawStatus } from './github/api';

// Review Phase 2 plan §3.7: what GitHub's answers say about a sign-off, for the deploy gate (approvals.ts). Pure: the
// reads are the client's, the states are approvals.ts'. Text from GitHub is untrusted: a base is read from a check
// run's summary only through one anchored marker, and kept only when it is a branch name.

export type SignOff = NonNullable<ApprovalStatus['record']>;

/** The marker a check run's summary ends with (plan §3.2): the base JSON-quoted (`<`, `>` escaped), the head a SHA. */
const MARKER_START = '<!-- suite:review-check v1 base=';
const MARKER =
  /^<!-- suite:review-check v1 base=("(?:[^"\\\p{Cc}]|\\.){1,2048}") head=([0-9a-f]{40}|[0-9a-f]{64}) -->\s*$/u;
/** A commit status's description ends with `· base <ref>` when it fits (plan §3.2). */
const STATUS_BASE = /(?:^| )· base (\S+)$/u;

/** A base ref as a sign-off recorded it, or null. */
function refOf(text: string): string | null {
  const ref = GitRefNameSchema.safeParse(text);
  return ref.success && ref.data === text ? text : null;
}

/** The base a check run's marker records for `head`, or null: no marker at the summary's end, or another head. */
export function markedBase(summary: string, head: string): string | null {
  const at = summary.lastIndexOf(MARKER_START);
  const match = at < 0 ? null : MARKER.exec(summary.slice(at));
  if (match === null || match[2] !== head) return null;
  try {
    const base: unknown = JSON.parse(match[1]!);
    return typeof base === 'string' ? refOf(base) : null;
  } catch {
    return null;
  }
}

/**
 * Review Phase 3 plan §3.3.5: the head a GitLab note's marker names, or null. GitLab's approvals carry no commit, so
 * an approval counts for the head the approver's own newest marked note names.
 */
export function markedHead(text: string): string | null {
  const at = text.lastIndexOf(MARKER_START);
  const match = at < 0 ? null : MARKER.exec(text.slice(at));
  return match === null ? null : match[2]!;
}

const APPROVED = /<!-- suite:review-approved head=([0-9a-f]{40}|[0-9a-f]{64}) -->/gu;

/**
 * The head a GitLab note's approved marker names (the last one), or null: a note that approved nothing, or whose
 * approval Request changes withdrew (security review of #358).
 */
export function approvedHead(text: string): string | null {
  return [...text.matchAll(APPROVED)].at(-1)?.[1] ?? null;
}

function statusBase(description: string): string | null {
  const match = STATUS_BASE.exec(description);
  return match === null ? null : refOf(match[1]!);
}

/**
 * The newest item by `at` from a list GitHub gives newest first: on a tie, the first one (security review of #303).
 */
export const newest = <T>(items: T[], at: (item: T) => string): T | undefined =>
  items.reduce<T | undefined>(
    (best, item) => (best === undefined || Date.parse(at(item)) > Date.parse(at(best)) ? item : best),
    undefined,
  );

/** The pull request that produced commit `d`: merged into it, else headed by it, else the first that contains it. */
export const producer = (pulls: RawCommitPull[], d: string): RawCommitPull | undefined =>
  pulls.find((p) => p.merged && p.mergeSha === d) ?? pulls.find((p) => p.headSha === d) ?? pulls[0];

/**
 * This App's newest check run named `check` on `head`, or null. 'noAppIdentity' when the runs can't be told apart:
 * any collaborator's App may name a check QA, so only the runs of the App the account signs in with (`clientId`)
 * count, and a run that doesn't name its App could be anyone's (plan §1.2 item 3).
 */
export function checkRunSignOff(
  runs: RawCheckRun[],
  head: string,
  check: string,
  clientId: string | null,
): SignOff | null | 'noAppIdentity' {
  const named = runs.filter((run) => run.name === check && run.headSha === head);
  if (named.length === 0) return null;
  if (clientId === null || named.some((run) => run.appClientId === null)) return 'noAppIdentity';
  const ours = newest(
    named.filter((run) => run.appClientId === clientId),
    (run) => run.completedAt,
  );
  return ours === undefined
    ? null
    : {
        kind: 'checkRun',
        name: check,
        conclusion: ours.conclusion,
        sha: head,
        base: markedBase(ours.summary, head),
        url: ours.url,
        at: ours.completedAt,
      };
}

/** The newest commit status named `check` on `head` (token mode), which any collaborator could have set; or null. */
export function statusSignOff(statuses: RawStatus[], head: string, check: string): SignOff | null {
  const found = newest(
    statuses.filter((s) => s.context === check),
    (s) => s.createdAt,
  );
  if (found === undefined) return null;
  return {
    kind: 'status',
    name: check,
    conclusion: found.state === 'success' ? 'success' : found.state === 'pending' ? 'other' : 'failure',
    sha: head,
    base: statusBase(found.description),
    url: null,
    at: found.createdAt,
  };
}

/**
 * Who may approve: the repository's owner, a member of its organisation or a collaborator, never a bot. On a public
 * repository anyone can approve, so an outsider's review proves nothing (security review of #303, B1). GitHub's
 * `author_association` is the signal; `GET /collaborators/{login}/permission` would be the exact one.
 */
const WRITERS = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);

/**
 * Each writer's latest decision on a pull request, its author's aside: an APPROVED, CHANGES_REQUESTED or DISMISSED
 * review, also one whose commit is gone. A comment after an approval doesn't withdraw it, as on GitHub. Reviews come
 * oldest first, so on a tie the later one stands.
 */
export function decisions(reviews: RawReview[], author: string): RawReview[] {
  const latest = new Map<string, RawReview>();
  for (const review of reviews) {
    if (review.state === 'COMMENTED' || review.bot || !WRITERS.has(review.association)) continue;
    if (sameLogin(review.login, author)) continue;
    const key = review.login.toLowerCase();
    const kept = latest.get(key);
    if (kept === undefined || Date.parse(review.submittedAt) >= Date.parse(kept.submittedAt))
      latest.set(key, review);
  }
  return [...latest.values()];
}
