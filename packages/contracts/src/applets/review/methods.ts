import { z } from 'zod';

import { boundedList } from '#contracts/bounded';
import { method, VoidResult } from '#contracts/catalog';
import { EnvironmentKeySchema } from '#contracts/projects';
import { Sha256HexSchema } from '#contracts/protection';
import { GitRefNameSchema, PullNumberSchema, RepoRefSchema, REPOSITORIES_LIST_MAX } from './repos';
import {
  BaseChecklistsSchema,
  PULLS_LIST_MAX,
  PullDetailSchema,
  PullFilterSchema,
  PullSummarySchema,
} from './pulls';
import {
  ChecklistChoiceSchema,
  NOTE_MAX,
  ReviewSessionSchema,
  ReviewSessionSummarySchema,
  ReviewSubmissionSchema,
  SESSIONS_LIST_MAX,
  SessionPatchSchema,
  ReviewSessionStateSchema,
  StepResultSchema,
  SUMMARY_MAX,
  VerdictSchema,
} from './sessions';
import { ReviewIdSchema } from './checklists';
import { SubmitPreviewSchema } from './submit';

// Review design §3.6. The review work packages are numbered 14.x: the core implements these in WP 14.3 on WP 14.2's
// GitHub client; until then it answers UNSUPPORTED and the mock answers. Every call needs an account for the
// repository's host (ACCOUNT_REQUIRED otherwise), except resolve, which reports the account it found.

const bySession = z.object({ sessionId: z.string() });
const byRepository = z.object({ repository: RepoRefSchema });

export const REVIEW_METHODS = {
  // A Project's repository (its `review.repository`, else its git remote), or one typed as owner/name or a URL; give
  // exactly one. Rejects INVALID_INPUT (data.reason 'notARepository') for text that names no repository, NOT_FOUND
  // for a Project with neither.
  // defaultBranch and canPush are null without an account.
  'review.repositories.resolve': method(
    z
      .object({ projectId: z.string().optional(), text: z.string().trim().min(1).max(2048).optional() })
      .refine((params) => (params.projectId === undefined) !== (params.text === undefined), {
        message: 'Give projectId or text',
      }),
    z.object({
      repository: RepoRefSchema,
      accountId: z.string().nullable(),
      defaultBranch: GitRefNameSchema.nullable(),
      canPush: z.boolean().nullable(),
    }),
    '14.3',
  ),
  // The repositories the App's installations reach (the picker without a Project); no items in token mode.
  'review.repositories.list': method(
    z.object({ accountId: z.string() }),
    boundedList(RepoRefSchema, REPOSITORIES_LIST_MAX),
    '14.3',
  ),
  'review.pulls.list': method(
    z.object({ ...byRepository.shape, filter: PullFilterSchema }),
    z.array(PullSummarySchema).max(PULLS_LIST_MAX),
    '14.3',
  ),
  'review.pulls.get': method(
    z.object({ ...byRepository.shape, number: PullNumberSchema }),
    PullDetailSchema,
    '14.3',
  ),
  'review.checklists.list': method(
    z.object({ ...byRepository.shape, baseRef: GitRefNameSchema }),
    BaseChecklistsSchema,
    '14.3',
  ),
  // Newest first, at most SESSIONS_LIST_MAX.
  'review.sessions.list': method(
    z.object({ repository: RepoRefSchema.optional(), state: ReviewSessionStateSchema.optional() }),
    z.array(ReviewSessionSummarySchema).max(SESSIONS_LIST_MAX),
    '14.3',
  ),
  'review.sessions.get': method(bySession, ReviewSessionSchema, '14.3'),
  'review.sessions.remove': method(bySession, VoidResult, '14.3'),
  // Pins the current head as the tested commit. Returns the pull request's current session (open, or submitted and
  // so signed off at least once) when there is one; restart marks it superseded and starts again at the current head
  // (Start over).
  'review.sessions.start': method(
    z.object({
      ...byRepository.shape,
      number: PullNumberSchema,
      checklist: ChecklistChoiceSchema,
      projectId: z.string().optional(),
      environmentKey: EnvironmentKeySchema.optional(),
      restart: z.boolean().optional(),
    }),
    ReviewSessionSchema,
    '14.3',
  ),
  // The tester's own steps get ids `added-<slugified title>` (de-duplicated), so their results survive edits to others.
  'review.sessions.update': method(
    z.object({ sessionId: z.string(), patch: SessionPatchSchema }),
    ReviewSessionSchema,
    '14.3',
  ),
  // Not for a superseded session (INVALID_INPUT, data.reason 'superseded', as for update, preview and post); `note`
  // replaces the step's note when given.
  'review.sessions.setStep': method(
    z.object({
      sessionId: z.string(),
      stepId: ReviewIdSchema,
      result: StepResultSchema.nullable(),
      note: z.string().max(NOTE_MAX).optional(),
    }),
    VoidResult,
    '14.3',
  ),
  // A session that isn't superseded; a submitted one may be signed off again. Rejects INVALID_INPUT (data.reason: the
  // VerdictBlock) for a verdict verdictBlocks refuses.
  'review.submit.preview': method(
    z.object({ sessionId: z.string(), verdict: VerdictSchema, summary: z.string().max(SUMMARY_MAX) }),
    SubmitPreviewSchema,
    '14.3',
  ),
  // beyond spec §3.6: `review.submit` is named review.submit.post, because a method can't share its name with the
  // review.submit.* group in the typed client. Posts the preview with that hash (PREVIEW_REQUIRED, REVIEW_STALE); or,
  // with `retry`, only the parts a partial submission is missing.
  'review.submit.post': method(
    z.union([
      z.strictObject({
        sessionId: z.string(),
        previewHash: Sha256HexSchema,
        acknowledge: z.array(z.literal('headMoved')).max(1).optional(),
      }),
      z.strictObject({ sessionId: z.string(), retry: z.string() }),
    ]),
    ReviewSubmissionSchema,
    '14.3',
  ),
} as const;
