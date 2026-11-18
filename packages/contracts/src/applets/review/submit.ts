import { z } from 'zod';

import { Sha256HexSchema } from '#contracts/protection';
import { CheckNameSchema } from './checklists';
import { GitRefNameSchema, GitShaSchema, PullNumberSchema, RepoRefSchema, type RepoRef } from './repos';
import { VerdictSchema, type Verdict } from './sessions';

// Review design §3.5: signing off. The preview returns exactly what will be posted, with the SHA-256 of its canonical
// JSON (its headSha included, so acknowledging a moved head is tied to the head the user saw); posting refuses
// PREVIEW_REQUIRED (reason 'mismatch') when anything changed since, and REVIEW_STALE when the head moved and the user
// didn't acknowledge it. Posting is the review, then the summary comment, then the check run
// (or, signed in with a token, a commit status), each recorded as it succeeds.

/** Warnings the finish dialog shows (§4.1). */
export const SUBMIT_WARNINGS = [
  'headMoved', // someone pushed after the session started: Post becomes "Post for <sha7> anyway"
  'noWriteAccess', // the account can't push: GitHub records the review, but it doesn't count
  'ownPullRequest', // only Comment only is offered
  'stepsUnanswered',
  'blockedSteps',
  'tokenNoChecks', // signed in with a token: a commit status is posted instead of a check run
  // Phase 2 plan §3.1 and §3.2:
  'baseChanged', // the pull request now targets another base: Approve waits for Update
  'carriedSteps', // some results were carried from an older commit by Update, and the text says so
  // Phase 3 plan §3.2.3 and §3.3.4:
  'partialChecklist', // the session's mode left steps out, so no check run or status is posted
  'approvalWithdrawn', // GitLab: Request changes withdraws the tester's standing approval
] as const;
export type SubmitWarning = (typeof SUBMIT_WARNINGS)[number];

export const CHECK_CONCLUSIONS = ['success', 'failure', 'neutral'] as const;

/** The record posted on the tested commit: a check run (App sign-in), a commit status (token), or none. */
export type SubmitRecord =
  | {
      kind: 'checkRun';
      name: string;
      conclusion: (typeof CHECK_CONCLUSIONS)[number];
      title: string; // "6 of 7 passed"
      summary: string; // Markdown
    }
  | { kind: 'status'; context: string; state: 'success' | 'failure'; description: string }
  | { kind: 'none' };

/**
 * Exactly what review.submit.post posts. Bodies are Markdown, shown to the user as text. Review Phase 3 plan §3.3.5:
 * on GitLab the review body joins the summary note, the record is a commit status, `externalCheck` is the answer to an
 * external status check of the check's name when the project has one, and `unapprove` withdraws the tester's standing
 * approval (Request changes, Withdraw).
 */
export interface SubmitPreview {
  previewHash: string;
  testedSha: string;
  headSha: string;
  review: { event: 'APPROVE' | 'REQUEST_CHANGES' | 'COMMENT'; body: string };
  record: SubmitRecord;
  comment: { mode: 'create' | 'update'; body: string };
  warnings: SubmitWarning[];
  externalCheck: { name: string; status: 'passed' | 'failed' } | null;
  unapprove: boolean;
}

/**
 * `data` of PREVIEW_REQUIRED from review.submit.post: 'missing' when nothing was previewed with that hash (or the core
 * restarted since), 'expired' when the preview is older than PREVIEW_TTL_MS, 'mismatch' when what would be posted
 * changed. No risk class: a sign-off touches no environment (§3.11).
 */
export interface SignOffPreviewRequiredData {
  reason: 'missing' | 'expired' | 'mismatch';
}

/** `data` of REVIEW_STALE. */
export interface ReviewStaleData {
  testedSha: string;
  headSha: string;
}

/**
 * The `data` of a `reviewSignOff` timeline event (§3.6); its targetRef is `owner/repo#n@sha7`. Phase 2 adds the base
 * it was signed off against and how many results Update carried from an older commit.
 */
export interface ReviewSignOffData {
  repository: RepoRef;
  number: number;
  sha: string;
  verdict: Verdict;
  passed: number;
  failed: number;
  blocked: number;
  na: number;
  checkName: string;
  reviewUrl: string | null;
  baseRef?: string;
  carried?: number;
}

/**
 * Phase 2 plan §3.2: withdrawing the QA check after a retarget. It posts one `failure` record (never `neutral`, which a
 * required check accepts) on the head the tester's Approve was posted on, after its own preview: no review and no
 * comment, so it isn't a sign-off. review.withdraw.post refuses PREVIEW_REQUIRED as sign-offs do.
 */
export interface WithdrawPreview {
  previewHash: string;
  sha: string;
  record:
    | { kind: 'checkRun'; name: string; conclusion: 'failure'; title: string; summary: string }
    | { kind: 'status'; context: string; state: 'failure'; description: string };
  /**
   * Review Phase 3 plan §3.3.5: on GitLab, the external status check's `failed` and the tester's approval withdrawn,
   * so the preview (and its hash) holds every call the withdrawal makes.
   */
  externalCheck: { name: string; status: 'failed' } | null;
  unapprove: boolean;
}

export interface WithdrawRecord {
  record: { kind: 'checkRun' | 'status'; id: string; url: string | null };
  /** GitLab's external status check it answered; null when there was none. */
  external: { id: string; url: string | null } | null;
  /** Whether the approval was withdrawn: null when the preview asked for none, false when that call failed. */
  unapproved: boolean | null;
}

/** §3.5's table: what each verdict posts. Comment only posts no commit status. */
export const VERDICT_POSTS = {
  approve: { event: 'APPROVE', conclusion: 'success', status: 'success' },
  requestChanges: { event: 'REQUEST_CHANGES', conclusion: 'failure', status: 'failure' },
  comment: { event: 'COMMENT', conclusion: 'neutral', status: null },
} as const satisfies Record<
  Verdict,
  {
    event: SubmitPreview['review']['event'];
    conclusion: (typeof CHECK_CONCLUSIONS)[number];
    status: 'success' | 'failure' | null;
  }
>;

/** The hidden marker that, with the signed-in login, finds the tester's own summary comment (§3.5). */
export const SUMMARY_COMMENT_MARKER = '<!-- suite:review-summary -->';

/** GitHub refuses bodies over 65,536 characters; posted bodies stay below this, ending "… and 12 more steps". */
export const POSTED_BODY_MAX = 60_000;

export const SubmitWarningSchema = z.enum(SUBMIT_WARNINGS);

const body = z.string().max(POSTED_BODY_MAX);

export const SubmitRecordSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('checkRun'),
    name: CheckNameSchema,
    conclusion: z.enum(CHECK_CONCLUSIONS),
    title: z.string().min(1).max(200),
    summary: body,
  }),
  z.object({
    kind: z.literal('status'),
    context: CheckNameSchema,
    state: z.enum(['success', 'failure']),
    description: z.string().max(140), // GitHub's limit for a status description
  }),
  z.object({ kind: z.literal('none') }),
]);

export const SubmitPreviewSchema = z.object({
  previewHash: Sha256HexSchema,
  testedSha: GitShaSchema,
  headSha: GitShaSchema,
  review: z.object({ event: z.enum(['APPROVE', 'REQUEST_CHANGES', 'COMMENT']), body }),
  record: SubmitRecordSchema,
  comment: z.object({ mode: z.enum(['create', 'update']), body }),
  warnings: z.array(SubmitWarningSchema),
  externalCheck: z
    .object({ name: CheckNameSchema, status: z.enum(['passed', 'failed']) })
    .nullable()
    .default(null),
  unapprove: z.boolean().default(false),
});

export const SignOffPreviewRequiredDataSchema = z.object({
  reason: z.enum(['missing', 'expired', 'mismatch']),
});

export const ReviewStaleDataSchema = z.object({ testedSha: GitShaSchema, headSha: GitShaSchema });

export const ReviewSignOffDataSchema = z.object({
  repository: RepoRefSchema,
  number: PullNumberSchema,
  sha: GitShaSchema,
  verdict: VerdictSchema,
  passed: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  blocked: z.number().int().nonnegative(),
  na: z.number().int().nonnegative(),
  checkName: CheckNameSchema,
  reviewUrl: z.string().nullable(),
  baseRef: GitRefNameSchema.optional(),
  carried: z.number().int().nonnegative().optional(),
});

export const WithdrawPreviewSchema = z.object({
  previewHash: Sha256HexSchema,
  sha: GitShaSchema,
  record: z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('checkRun'),
      name: CheckNameSchema,
      conclusion: z.literal('failure'),
      title: z.string().min(1).max(200),
      summary: body,
    }),
    z.object({
      kind: z.literal('status'),
      context: CheckNameSchema,
      state: z.literal('failure'),
      description: z.string().max(140),
    }),
  ]),
  externalCheck: z
    .object({ name: CheckNameSchema, status: z.literal('failed') })
    .nullable()
    .default(null),
  unapprove: z.boolean().default(false),
});

export const WithdrawRecordSchema = z.object({
  record: z.object({
    kind: z.enum(['checkRun', 'status']),
    id: z.string().max(256),
    url: z.string().max(2048).nullable(),
  }),
  external: z
    .object({ id: z.string().max(256), url: z.string().max(2048).nullable() })
    .nullable()
    .default(null),
  unapproved: z.boolean().nullable().default(null),
});
