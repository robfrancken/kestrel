import { z } from 'zod';

import { LOGIN_MAX } from '#contracts/accounts';
import { ReleaseGateStateSchema, type ReleaseGateState } from '#contracts/gates';
import { EnvironmentKeySchema } from '#contracts/projects';
import { CheckNameSchema, GateModeSchema, type GateMode } from './checklists';
import { GitRefNameSchema, GitShaSchema, PullNumberSchema, RepoRefSchema, type RepoRef } from './repos';
import { PULL_TITLE_MAX, URL_MAX } from './sessions';

// Review design §3.10 and the Phase 2 plan §3.7: whether the exact commit being deployed was signed off. For a commit
// D: the pull request that produced it (merged into D, or whose head is D), that pull request's final head H, the
// newest record on H from this App (a check run; a commit status with a token), and an APPROVED review on H by someone
// other than its author. `review`'s release-gate provider and review.approvals.forCommit both answer with this, so
// deploy's plan row and review's approval view can't disagree. GitHub's branch protection stays the hard gate.

/**
 * Why a state is what it is. `unknown`: not signed in, unreachable, rate-limited, the App not installed, no way to
 * tell this App's check runs from others', no repository for the Project, or the gate's 10 s timeout. `stale`: new
 * commits since the approval (headMoved), a retarget (baseChanged), or D is inside the pull request but is neither its
 * head nor its merge (intermediateCommit). `pending` with noApproval: a success record but no approving review.
 */
export const APPROVAL_REASONS = [
  'notSignedIn',
  'unreachable',
  'rateLimited',
  'notInstalled',
  'noAppIdentity',
  'noRepository',
  'timeout',
  'headMoved',
  'baseChanged',
  'intermediateCommit',
  'noApproval',
  // Review Phase 3 plan §3.4: the gate across a range.
  'rangeUnknown', // deploy can't say what is live, and the gate is required
  'rangeTooLarge', // the live commit isn't within RANGE_COMMITS_MAX commits, or more than RANGE_PULLS_MAX pull requests
  'unreviewedCommits', // a commit on the branch came from no pull request (a direct push)
] as const;
export type ApprovalReason = (typeof APPROVAL_REASONS)[number];

/** Review Phase 3 plan §3.4: how far the range walk goes, and how many pull requests it checks. */
export const RANGE_COMMITS_MAX = 500;
export const RANGE_PULLS_MAX = 30;

/** Each pull request merged since the live commit, with its own state (the range's answer is the most severe). */
export interface ApprovalRange {
  since: string; // the commit live on the environment
  pulls: {
    number: number;
    title: string;
    url: string;
    state: ReleaseGateState;
    reason: ApprovalReason | null;
  }[];
  unreviewed: number; // first-parent commits that came from no pull request
  truncated: boolean;
}

export interface ApprovalStatus {
  repository: RepoRef | null;
  sha: string | null; // D; a branch resolved to its head
  state: ReleaseGateState;
  reason: ApprovalReason | null;
  /** The gate's mode for the environment, when asked with a Project and an environment key. */
  mode: GateMode | null;
  summary: string; // one line: "QA: approved by @ana on 3f2a1c0 (#128, base main), 2 h ago"
  pull: {
    number: number;
    title: string;
    url: string;
    state: 'open' | 'merged' | 'closed';
    headSha: string;
    baseRef: string;
    mergeSha: string | null;
  } | null;
  record: {
    kind: 'checkRun' | 'status';
    name: string;
    conclusion: 'success' | 'failure' | 'neutral' | 'other';
    sha: string;
    base: string | null; // the base the sign-off recorded; null when it recorded none
    url: string | null;
    at: string;
  } | null;
  approvedBy: { login: string; at: string; url: string | null } | null;
  /** Review Phase 3 plan §3.4: with `since`, every pull request of the range; null otherwise. */
  range: ApprovalRange | null;
}

export const ApprovalReasonSchema = z.enum(APPROVAL_REASONS);

const url = z.string().max(URL_MAX);

export const ApprovalStatusSchema = z.object({
  repository: RepoRefSchema.nullable(),
  sha: GitShaSchema.nullable(),
  state: ReleaseGateStateSchema,
  reason: ApprovalReasonSchema.nullable(),
  mode: GateModeSchema.nullable(),
  summary: z
    .string()
    .min(1)
    .max(500)
    .regex(/^[^\r\n]*$/, 'One line'),
  pull: z
    .object({
      number: PullNumberSchema,
      title: z.string().max(PULL_TITLE_MAX),
      url,
      state: z.enum(['open', 'merged', 'closed']),
      headSha: GitShaSchema,
      baseRef: GitRefNameSchema,
      mergeSha: GitShaSchema.nullable(),
    })
    .nullable(),
  record: z
    .object({
      kind: z.enum(['checkRun', 'status']),
      name: CheckNameSchema,
      conclusion: z.enum(['success', 'failure', 'neutral', 'other']),
      sha: GitShaSchema,
      base: GitRefNameSchema.nullable(),
      url: url.nullable(),
      at: z.string(),
    })
    .nullable(),
  approvedBy: z
    .object({ login: z.string().min(1).max(LOGIN_MAX), at: z.string(), url: url.nullable() })
    .nullable(),
  range: z
    .object({
      since: GitShaSchema,
      pulls: z
        .array(
          z.object({
            number: PullNumberSchema,
            title: z.string().max(PULL_TITLE_MAX),
            url,
            state: ReleaseGateStateSchema,
            reason: ApprovalReasonSchema.nullable(),
          }),
        )
        .max(RANGE_PULLS_MAX),
      unreviewed: z.number().int().nonnegative(),
      truncated: z.boolean(),
    })
    .nullable()
    .default(null),
});

const id = z.string().min(1).max(256);

/**
 * review.approvals.forCommit's params: a Project (its repository, and its gate mode with an environment key) or a
 * repository; a commit or a branch. Exactly one of each. Review Phase 3 plan §3.4: `since`, the commit live on the
 * environment, asks about every pull request merged after it.
 */
export const ApprovalQuerySchema = z
  .strictObject({
    projectId: id.optional(),
    repository: RepoRefSchema.optional(),
    environmentKey: EnvironmentKeySchema.optional(),
    sha: GitShaSchema.optional(),
    branch: GitRefNameSchema.optional(),
    // null: what is live isn't known (a first deploy), which answers rangeUnknown where the gate is required.
    since: GitShaSchema.nullable().optional(),
  })
  .refine((query) => (query.projectId === undefined) !== (query.repository === undefined), {
    message: 'Give projectId or repository',
  })
  .refine((query) => (query.sha === undefined) !== (query.branch === undefined), {
    message: 'Give sha or branch',
  })
  .refine((query) => query.environmentKey === undefined || query.projectId !== undefined, {
    message: 'environmentKey needs projectId',
    path: ['environmentKey'],
  });
