import { z } from 'zod';

import { LOGIN_MAX } from '#contracts/accounts';
import { ACCOUNTS_MAX, AccountHostSchema } from '#contracts/accounts';
import { PULL_CHECKBOXES_MAX } from './checkboxes';
import {
  CheckNameSchema,
  REVIEW_LIMITS,
  ReviewChecklistSchema,
  StepTitleSchema,
  type ReviewChecklist,
} from './checklists';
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
  /** Phase 2 plan §3.6: the body's checkbox titles (pullCheckboxes), which a session starts with by default. */
  checkboxes: string[];
}

/** Phase 2 plan §3.8: review.pulls.toTest answers at most this many, for Home's *Pull requests to test*. */
export const PULLS_TO_TEST_MAX = 20;
export const PULL_TO_TEST_REASONS = ['newCommits', 'baseChanged', 'requested', 'testing'] as const;
export type PullToTestReason = (typeof PULL_TO_TEST_REASONS)[number];

/**
 * A pull request waiting for the user, across repositories: a tested one with new commits or a new base, one whose
 * review is requested from them (GitHub's search, per account), or one they are testing with steps unanswered.
 */
export interface PullToTest {
  repository: RepoRef;
  number: number;
  title: string;
  url: string;
  reason: PullToTestReason;
  updatedAt: string;
  testedSha: string | null;
  headSha: string | null;
}

/** `unreachable`: the account hosts whose search failed (offline, rate-limited), so the list may miss some. */
export interface PullsToTest {
  items: PullToTest[];
  truncated: boolean;
  unreachable: string[];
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
  checkboxes: z.array(StepTitleSchema).max(PULL_CHECKBOXES_MAX).default([]),
});

export const PullToTestSchema = z.object({
  repository: RepoRefSchema,
  number: PullNumberSchema,
  title: z.string().max(PULL_TITLE_MAX),
  url: z.string().max(URL_MAX),
  reason: z.enum(PULL_TO_TEST_REASONS),
  updatedAt: z.string(),
  testedSha: GitShaSchema.nullable(),
  headSha: GitShaSchema.nullable(),
});

/** At most one unreachable entry per account; accounts are one per kind and host. */
export const PullsToTestSchema = z.object({
  items: z.array(PullToTestSchema).max(PULLS_TO_TEST_MAX),
  truncated: z.boolean(),
  unreachable: z.array(AccountHostSchema).max(ACCOUNTS_MAX),
});

export const BaseChecklistsSchema = z.object({
  checklists: z.array(ReviewChecklistSchema).max(REVIEW_LIMITS.checklists),
  check: CheckNameSchema,
  source: z.object({ ref: GitRefNameSchema, sha: z.string() }).nullable(),
  problem: z.object({ message: z.string(), line: z.number().int().nullable() }).nullable(),
});
