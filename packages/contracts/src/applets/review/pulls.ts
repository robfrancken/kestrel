import { z } from 'zod';

import { LOGIN_MAX } from '#contracts/accounts';
import { CheckNameSchema, REVIEW_LIMITS, ReviewChecklistSchema, type ReviewChecklist } from './checklists';
import { GitRefNameSchema, GitShaSchema, PullNumberSchema, RepoRefSchema, type RepoRef } from './repos';
import { PULL_TITLE_MAX, URL_MAX, VerdictSchema, type Verdict } from './sessions';

// Review design §2.1 item 4 and §3.6: open pull requests, one pull request's detail, and the checklists of its base
// branch. Lists are the 100 most recently updated; the core answers refreshes from its ETag cache.

export const PULL_FILTERS = ['all', 'reviewRequested', 'mine'] as const;
export type PullFilter = (typeof PULL_FILTERS)[number];

/** A pull request's body is shown as plain text and capped at 64 KB. */
export const PULL_BODY_MAX = 64 * 1024;
/** review.pulls.list answers the most recently updated open pull requests, at most this many. */
export const PULLS_LIST_MAX = 100;

export interface PullSummary {
  repository: RepoRef;
  number: number;
  title: string;
  url: string;
  author: { login: string; association: string }; // association as the host reports it (OWNER, CONTRIBUTOR …)
  headRef: string;
  headSha: string;
  baseRef: string;
  fork: boolean;
  draft: boolean;
  updatedAt: string;
  reviewRequestedFromMe: boolean; // includes requests to a team the user is in
  mine: boolean;
  lastSession: { id: string; testedSha: string; verdict: Verdict | null; state: 'open' | 'submitted' } | null;
}

export interface PullDetail extends PullSummary {
  body: string;
  commits: number;
  changedFiles: number;
}

/**
 * The checklists of the base branch's project file (RV4). `source` is the ref and blob read (null when there is no
 * file); `problem` says why the built-in checklist is used instead of an invalid file (beyond spec §3.6: with its
 * line, as Project.fileError has, for the banner).
 */
export interface BaseChecklists {
  checklists: ReviewChecklist[];
  check: string; // the section's check name, else DEFAULT_CHECK_NAME: what the built-in checklist posts as
  source: { ref: string; sha: string } | null;
  problem: { message: string; line: number | null } | null;
}

export const PullFilterSchema = z.enum(PULL_FILTERS);

export const PullSummarySchema = z.object({
  repository: RepoRefSchema,
  number: PullNumberSchema,
  title: z.string().max(PULL_TITLE_MAX),
  url: z.string().max(URL_MAX),
  author: z.object({ login: z.string().max(LOGIN_MAX), association: z.string().max(40) }),
  headRef: GitRefNameSchema,
  headSha: GitShaSchema,
  baseRef: GitRefNameSchema,
  fork: z.boolean(),
  draft: z.boolean(),
  updatedAt: z.string(),
  reviewRequestedFromMe: z.boolean(),
  mine: z.boolean(),
  lastSession: z
    .object({
      id: z.string(),
      testedSha: GitShaSchema,
      verdict: VerdictSchema.nullable(),
      state: z.enum(['open', 'submitted']),
    })
    .nullable(),
});

export const PullDetailSchema = z.object({
  ...PullSummarySchema.shape,
  body: z.string().max(PULL_BODY_MAX),
  commits: z.number().int().nonnegative(),
  changedFiles: z.number().int().nonnegative(),
});

export const BaseChecklistsSchema = z.object({
  checklists: z.array(ReviewChecklistSchema).max(REVIEW_LIMITS.checklists),
  check: CheckNameSchema,
  source: z.object({ ref: GitRefNameSchema, sha: z.string() }).nullable(),
  problem: z.object({ message: z.string(), line: z.number().int().nullable() }).nullable(),
});
