import { z } from 'zod';

import { CapturedRequestSchema, type CapturedRequest } from '#contracts/capture';
import { Sha256HexSchema } from '#contracts/protection';
import { RowsDiffSchema, type RowsDiff } from '#contracts/snapshots';
import { BrowserUrlSchema } from './browser';
import { ReviewIdSchema } from './checklists';
import { GitShaSchema } from './repos';
import { POSTED_BODY_MAX } from './submit';

// Findings with server-side evidence (capture and snapshot design §8.3, §14, §16.3; review design 14.14; WP 14.14a,
// REVIEW-26). A finding is a bug report filed from one step of a session: the step's screenshot, the review window's
// capture of it, the site's own records of the step's requests (CaptureApi.forFinding: SQL with bindings, logs,
// exceptions, mail and jobs, redacted by capture before the core sees them) and the step's database diff. The finding
// keeps its own copy of each, under the session's evidence retention, so capture's 24 hours never take it.
//
// It posts as a review comment or an issue, only after review.findings.preview: post names the preview's hash and
// nothing else, so what is posted is what was shown (PREVIEW_REQUIRED, SignOffPreviewRequiredData, when it changed or
// expired, as a sign-off). The posted text carries counts and links only: never SQL, a log line, a body or a row value.
//
// The step diff needs a snapshot when the step begins: with Track database changes on, review.findings.stepStarted
// takes one the first time a step is focused, on the branch database of a site in a local environment only.
//
// Lifecycle: findings go with their session; Update and Start over move them to the session that supersedes it, as
// they move its evidence (RV13); a finding stays when its screenshot or capture is removed, with evidenceId or
// captureId then null. They count toward EVIDENCE_TOTAL_MAX_BYTES and go with the evidence's retention.

/** A finding's id: a UUIDv7, as the core and the mock make every persisted id. */
export const FINDING_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const FINDINGS_PER_SESSION_MAX = 50;
export const FINDING_TITLE_MAX = 200;
export const FINDING_DESCRIPTION_MAX = 4_000;
/** CaptureApi.forFinding's cap: the step's requests kept with the finding. */
export const FINDING_REQUESTS_MAX = 200;
/** The whole bundle's JSON; past it, the core leaves out the newest requests and counts them in requestsOmitted. */
export const FINDING_MAX_BYTES = 16 * 1024 * 1024;
/** GitHub's and GitLab's issue titles are longer; posted titles stay below this. */
export const FINDING_ISSUE_TITLE_MAX = 256;
/** How often one finding may be posted (each post adds a comment or an issue). */
export const FINDING_POSTS_MAX = 10;

/** Where a finding posts: a comment on the pull or merge request, or an issue in its repository. */
export const FINDING_TARGETS = ['comment', 'issue'] as const;
export type FindingTarget = (typeof FINDING_TARGETS)[number];

/**
 * The step diff's state in a finding: `ready` with the diff; `notTracked` when the session didn't track database
 * changes, or the step began before it did; `noDatabase` when its target has no local branch database; `failed` when a
 * snapshot or the diff failed (the finding is filed without it).
 */
export const FINDING_DIFF_STATES = ['ready', 'notTracked', 'noDatabase', 'failed'] as const;
export type FindingDiffState = (typeof FINDING_DIFF_STATES)[number];

/**
 * `data.reason` of INVALID_INPUT from review.findings.*: past FINDINGS_PER_SESSION_MAX; on a session that was started
 * over; tracking turned on for a session whose target has no branch database in a local environment; and a finding
 * that would pass EVIDENCE_TOTAL_MAX_BYTES, which findings share with screenshots and captures.
 */
export const FINDING_REFUSALS = ['tooMany', 'superseded', 'notTrackable', 'storageFull'] as const;

/**
 * What review.findings.preview warns about: `issuesPermission`, an issue from a GitHub App sign-in whose installation
 * may not grant Issues: read and write yet (GitHub asks installers to approve it; the post is then REMOTE_FORBIDDEN);
 * `issuesDisabled`, an issue in a repository whose issues are turned off (GitHub then answers 410);
 * `alreadyPosted`, the finding was posted before, so this adds another; `headMoved`, the pull request moved past the
 * commit the finding was filed on.
 */
export const FINDING_POST_WARNINGS = [
  'issuesPermission',
  'issuesDisabled',
  'alreadyPosted',
  'headMoved',
] as const;
export type FindingPostWarning = (typeof FINDING_POST_WARNINGS)[number];

export interface ReviewFinding {
  id: string;
  sessionId: string;
  stepId: string;
  sha: string; // the commit the session tested
  title: string;
  description: string;
  url: string | null; // where the review window was, query values elided
  evidenceId: string | null; // the step's screenshot; null once it is removed
  captureId: string | null; // the review window's capture of the step; null once it is removed
  siteId: string | null; // the branch site whose requests were recorded
  requests: CapturedRequest[]; // redacted by capture, oldest first, all of siteId's (none without a site)
  requestsOmitted: number; // past FINDING_REQUESTS_MAX or FINDING_MAX_BYTES
  requestsInvalid: number; // records capture returned that didn't parse, left out
  diff: RowsDiff | null; // the step's database diff, a copy, exactly when diffState is ready
  diffState: FindingDiffState;
  posted: { as: FindingTarget; url: string; at: string }[];
  createdAt: string;
}

/** A finding without its records, for lists. */
export interface ReviewFindingSummary {
  id: string;
  sessionId: string;
  stepId: string;
  sha: string;
  title: string;
  counts: {
    requests: number;
    queries: number;
    exceptions: number;
    logs: number;
    mail: number;
    jobs: number;
    tables: number;
    rows: number;
  };
  screenshot: boolean;
  capture: boolean;
  posted: ReviewFinding['posted'];
  createdAt: string;
}

export interface FindingPreview {
  previewHash: string;
  as: FindingTarget;
  title: string | null; // an issue's, one line; null for a comment
  body: string;
  warnings: FindingPostWarning[];
}

/** Whether a session tracks database changes for its findings, and the snapshot of the step that began last. */
export interface FindingTracking {
  sessionId: string;
  available: boolean; // its target is a site with a branch database in a local environment
  on: boolean; // on by default when the database's estimate is 64 MB or smaller (design §14, Q13)
  estimateBytes: number | null; // the engine's own estimate; null when unknown
  step: {
    stepId: string;
    state: 'snapshotting' | 'ready' | 'failed';
    progress: number | null;
    jobId: string | null; // the snapshot's job while it runs, to follow and cancel (jobs.cancel); else null
  } | null;
}

export const FindingIdSchema = z.string().regex(FINDING_ID_PATTERN);
/** A screenshot's or capture's id: a UUIDv7 too. */
const recordId = z.string().regex(FINDING_ID_PATTERN);
export const FindingTargetSchema = z.enum(FINDING_TARGETS);

const count = z.number().int().nonnegative();
const entityId = z.string().min(1).max(256);
const at = z.string().max(64);
/** A posted comment's or issue's page: https only. */
const postedUrl = z
  .string()
  .max(2048)
  .regex(/^https:\/\/\S+$/);

export const FindingTitleSchema = z
  .string()
  .trim()
  .min(1)
  .max(FINDING_TITLE_MAX)
  .regex(/^[^\r\n]*$/, 'One line');
export const FindingDescriptionSchema = z.string().max(FINDING_DESCRIPTION_MAX);

const posted = z.array(z.object({ as: FindingTargetSchema, url: postedUrl, at })).max(FINDING_POSTS_MAX);

export const ReviewFindingSchema = z
  .object({
    id: FindingIdSchema,
    sessionId: entityId,
    stepId: ReviewIdSchema,
    sha: GitShaSchema,
    title: FindingTitleSchema,
    description: FindingDescriptionSchema,
    url: BrowserUrlSchema.nullable(),
    evidenceId: recordId.nullable(),
    captureId: recordId.nullable(),
    siteId: z.string().min(1).max(64).nullable(),
    requests: z.array(CapturedRequestSchema).max(FINDING_REQUESTS_MAX),
    requestsOmitted: count,
    requestsInvalid: count,
    diff: RowsDiffSchema.nullable(),
    diffState: z.enum(FINDING_DIFF_STATES),
    posted,
    createdAt: at,
  })
  .refine(
    (finding) =>
      (finding.diffState === 'ready') === (finding.diff !== null) &&
      finding.requests.every((request) => request.siteId === finding.siteId),
    'A diff exactly when it is ready, and only the records of its own site (none without one)',
  )
  .refine(
    (finding) => new TextEncoder().encode(JSON.stringify(finding)).length <= FINDING_MAX_BYTES,
    `At most ${FINDING_MAX_BYTES} bytes of JSON`,
  );

export const ReviewFindingSummarySchema = z.object({
  id: FindingIdSchema,
  sessionId: entityId,
  stepId: ReviewIdSchema,
  sha: GitShaSchema,
  title: FindingTitleSchema,
  counts: z.object({
    requests: count,
    queries: count,
    exceptions: count,
    logs: count,
    mail: count,
    jobs: count,
    tables: count,
    rows: count,
  }),
  screenshot: z.boolean(),
  capture: z.boolean(),
  posted,
  createdAt: at,
});

export const FindingPreviewSchema = z
  .object({
    previewHash: Sha256HexSchema,
    as: FindingTargetSchema,
    title: z
      .string()
      .min(1)
      .max(FINDING_ISSUE_TITLE_MAX)
      .regex(/^[^\r\n]*$/, 'One line')
      .nullable(),
    body: z.string().max(POSTED_BODY_MAX),
    warnings: z.array(z.enum(FINDING_POST_WARNINGS)).max(FINDING_POST_WARNINGS.length),
  })
  .refine((preview) => (preview.as === 'issue') === (preview.title !== null), {
    message: 'An issue, and only an issue, has a title',
    path: ['title'],
  });

export const FindingPostedSchema = z.object({ as: FindingTargetSchema, url: postedUrl });

export const FindingTrackingSchema = z.object({
  sessionId: entityId,
  available: z.boolean(),
  on: z.boolean(),
  estimateBytes: count.nullable(),
  step: z
    .object({
      stepId: ReviewIdSchema,
      state: z.enum(['snapshotting', 'ready', 'failed']),
      progress: z.number().min(0).max(1).nullable(),
      jobId: z.string().min(1).max(64).nullable(),
    })
    .nullable(),
});

/** review.findings.create's params: the step, the tester's words, and which screenshot and capture to bundle. */
export const FindingCreateSchema = z.strictObject({
  sessionId: entityId,
  stepId: ReviewIdSchema,
  title: FindingTitleSchema,
  description: FindingDescriptionSchema.optional(),
  // The step's newest of each when left out.
  evidenceId: recordId.optional(),
  captureId: recordId.optional(),
});

/** Why review.findings.changed was sent. */
export const FINDING_CHANGE_REASONS = ['created', 'removed', 'posted', 'tracking'] as const;
