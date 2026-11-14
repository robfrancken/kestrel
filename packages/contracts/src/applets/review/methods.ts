import { z } from 'zod';

import { AiContextPreviewSchema } from '#contracts/ai';
import { boundedList } from '#contracts/bounded';
import { method, NoParams, VoidResult } from '#contracts/catalog';
import { PERSONAS_MAX, PersonaSchema } from '#contracts/personas';
import { EnvironmentKeySchema } from '#contracts/projects';
import { Sha256HexSchema } from '#contracts/protection';
import { GitRefNameSchema, PullNumberSchema, RepoRefSchema, REPOSITORIES_LIST_MAX } from './repos';
import {
  BaseChecklistsSchema,
  PULLS_LIST_MAX,
  PullDetailSchema,
  PullFilterSchema,
  PullsToTestSchema,
  PullSummarySchema,
} from './pulls';
import {
  ChecklistChoiceSchema,
  NOTE_MAX,
  ReviewSessionSchema,
  SessionComparisonSchema,
  ReviewSessionSummarySchema,
  ReviewSubmissionSchema,
  SESSIONS_LIST_MAX,
  SessionPatchSchema,
  ReviewSessionStateSchema,
  StepResultSchema,
  SUMMARY_MAX,
  VerdictSchema,
} from './sessions';
import { ApprovalQuerySchema, ApprovalStatusSchema } from './approvals';
import { CheckNameSchema, ReviewIdSchema } from './checklists';
import {
  EVIDENCE_PER_SESSION_MAX,
  EvidenceAddSchema,
  EvidenceDataSchema,
  EvidenceExportParamsSchema,
  EvidenceExportSchema,
  ReviewEvidenceSchema,
} from './evidence';
import { ReviewSessionImageSchema } from './images';
import { PullPreflightSchema } from './preflight';
import { POSTED_BODY_MAX, SubmitPreviewSchema, WithdrawPreviewSchema, WithdrawRecordSchema } from './submit';
import {
  BROWSER_HOSTS_MAX,
  BROWSERS_MAX,
  BrowserHostSchema,
  BrowserNavigationSchema,
  BrowserOpenParamsSchema,
  BrowserOverlayParamsSchema,
  ReviewBrowserSchema,
} from './browser';
import {
  CAPTURE_LIMITS,
  CompareSideSchema,
  ReviewCaptureSchema,
  ReviewCaptureSummarySchema,
} from './captures';
import {
  ExploreStateSchema,
  NoteKindSchema,
  NOTES_PER_SESSION_MAX,
  NoteTextSchema,
  ReviewNoteSchema,
} from './explore';
import { ReviewRoleSchema } from './checklists';
import {
  FINDINGS_PER_SESSION_MAX,
  FindingCreateSchema,
  FindingIdSchema,
  FindingPostedSchema,
  FindingPreviewSchema,
  FindingTargetSchema,
  FindingTrackingSchema,
  ReviewFindingSchema,
  ReviewFindingSummarySchema,
} from './findings';

// Review design §3.6. The review work packages are numbered 14.x: the core implements these in WP 14.3 on WP 14.2's
// GitHub client; until then it answers UNSUPPORTED and the mock answers. Every call needs an account for the
// repository's host (ACCOUNT_REQUIRED otherwise), except resolve, which reports the account it found.

const bySession = z.object({ sessionId: z.string() });
const byRepository = z.object({ repository: RepoRefSchema });
// Phase 2's methods refuse unknown keys.
const session = z.strictObject({ sessionId: z.string().min(1).max(256) });
const byEvidence = z.strictObject({ evidenceId: z.string().min(1).max(256) });
// Phase 3's.
const id = z.string().min(1).max(256);
const byBrowser = z.strictObject({ browserId: id });
const byCapture = z.strictObject({ captureId: id });
const byNote = z.strictObject({ noteId: id });
// WP 14.14a's: ids by pattern.
const byFinding = z.strictObject({ findingId: FindingIdSchema });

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
      // Phase 2 plan §3.6: the pull request's own checkboxes become steps unless false.
      pullSteps: z.boolean().optional(),
      // Phase 3 plan §3.2.3: whose steps the session keeps (stepsForMode); default the setting review.mode.
      mode: ReviewRoleSchema.optional(),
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
  // VerdictBlock) for a verdict verdictBlocks refuses, and (Phase 3) 'exploratory' for an exploratory session, which
  // posts a wrap-up instead.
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

  // Phase 2 plan §3.1: what changed since the tested commit (GitHub's compare), and the steps Update would re-test.
  // Errors other than an unusable comparison (which is status 'unknown') pass through: RATE_LIMITED, AUTH_FAILED …
  'review.sessions.compare': method(session, SessionComparisonSchema, '14.9'),
  // Starts a new session at the pull request's head, from its base's checklist again, carrying the results of the
  // steps the comparison leaves alone and marking the rest `retest`; the old one is superseded and its evidence moves.
  // Rejects INVALID_INPUT (data.reason 'superseded' or 'headUnchanged'), NOT_FOUND for a file checklist gone from the
  // base.
  'review.sessions.updateHead': method(session, ReviewSessionSchema, '14.9'),
  // Phase 3 plan §3.2.4 (2.71.0): what asking AI for steps would send, as ai.context answers it: the pull request's
  // title and body (cut at STEP_SUGGEST_LIMITS.body), its changed file names (the first STEP_SUGGEST_LIMITS.files) and
  // the session's step titles, through the default AI provider. `needsReview` is always true: the user reads it, then
  // ai.complete sends exactly that by its hash. `blocked` says why it can't go (AI off, no provider …). NOT_FOUND for
  // an unknown session; ACCOUNT_REQUIRED as the other reads.
  'review.steps.suggest': method(session, AiContextPreviewSchema, '5.16'),
  // 2.74.0 (images.ts; review Phase 3 plan §3.5): the image CI built from the session's tested commit, read from its
  // `preview-image` commit status (a provider call that exists), or why there is none. It runs nothing: Run image
  // hands the image to sites.runImage, whose plan the user reads.
  'review.images.forSession': method(session, ReviewSessionImageSchema, '14.19'),
  // Phase 2 plan §3.2: after a retarget, a failure record on the head the tester's Approve was posted on; INVALID_INPUT
  // (data.reason 'nothingToWithdraw') when there is none. Post refuses PREVIEW_REQUIRED as review.submit.post does.
  'review.withdraw.preview': method(session, WithdrawPreviewSchema, '14.9'),
  'review.withdraw.post': method(
    z.strictObject({ sessionId: session.shape.sessionId, previewHash: Sha256HexSchema }),
    WithdrawRecordSchema,
    '14.9',
  ),

  // Phase 2 plan §3.4: screenshots per step. INVALID_INPUT with data.reason an EvidenceReason, or 'superseded'.
  'review.evidence.add': method(EvidenceAddSchema, ReviewEvidenceSchema, '14.10'),
  'review.evidence.list': method(
    session,
    z.array(ReviewEvidenceSchema).max(EVIDENCE_PER_SESSION_MAX),
    '14.10',
  ),
  'review.evidence.get': method(
    byEvidence,
    z.object({ evidence: ReviewEvidenceSchema, data: EvidenceDataSchema }),
    '14.10',
  ),
  'review.evidence.remove': method(byEvidence, VoidResult, '14.10'),
  // Writes `<path>/<owner>-<name>-<number>-<sha7>[-n]/` with the images and report.md; INVALID_INPUT (notChosen)
  // unless the user chose `path` in main's folder dialog.
  'review.evidence.export': method(EvidenceExportParamsSchema, EvidenceExportSchema, '14.10'),

  // Phase 2 plan §3.5: warnings before testing, and the recommended branch rules for an admin. Reads only.
  'review.preflight': method(
    z.strictObject({ ...byRepository.shape, number: PullNumberSchema, check: CheckNameSchema.optional() }),
    PullPreflightSchema,
    '14.11',
  ),

  // Phase 2 plan §3.7: whether a commit was signed off, as the release gate's provider sees it. Reads only.
  'review.approvals.forCommit': method(ApprovalQuerySchema, ApprovalStatusSchema, '14.12'),

  // Phase 2 plan §3.8: Home's *Pull requests to test*, across every account's repositories. Reads only.
  'review.pulls.toTest': method(NoParams, PullsToTestSchema, '14.13'),

  // Phase 3 plan §3.2.1: an exploratory session's timer, notes and wrap-up. INVALID_INPUT (data.reason
  // 'notExploratory') for a checklist session, 'superseded' for a superseded one.
  'review.explore.timer': method(
    z.strictObject({ sessionId: session.shape.sessionId, action: z.enum(['start', 'pause', 'resume']) }),
    ExploreStateSchema,
    '14.17',
  ),
  // The one comment a wrap-up posts (no review, check, status or approval), with its hash; post refuses
  // PREVIEW_REQUIRED as review.submit.post does.
  'review.explore.preview': method(
    z.strictObject({ sessionId: session.shape.sessionId, summary: z.string().max(SUMMARY_MAX) }),
    z.object({
      previewHash: Sha256HexSchema,
      comment: z.object({ mode: z.enum(['create', 'update']), body: z.string().max(POSTED_BODY_MAX) }),
    }),
    '14.17',
  ),
  'review.explore.post': method(
    z.strictObject({ sessionId: session.shape.sessionId, previewHash: Sha256HexSchema }),
    z.object({ comment: z.object({ id: z.string().max(256), url: z.string().max(2048) }) }),
    '14.17',
  ),
  'review.notes.list': method(session, z.array(ReviewNoteSchema).max(NOTES_PER_SESSION_MAX), '14.17'),
  // INVALID_INPUT (data.reason 'tooMany') past NOTES_PER_SESSION_MAX.
  'review.notes.add': method(
    z.strictObject({
      sessionId: session.shape.sessionId,
      kind: NoteKindSchema,
      text: NoteTextSchema,
      evidenceId: id.optional(),
    }),
    ReviewNoteSchema,
    '14.17',
  ),
  'review.notes.update': method(
    z.strictObject({ noteId: id, kind: NoteKindSchema.optional(), text: NoteTextSchema.optional() }),
    ReviewNoteSchema,
    '14.17',
  ),
  'review.notes.remove': method(byNote, VoidResult, '14.17'),

  // Phase 3 plan §3.1: the review window, driven only by the window that opened it (NOT_FOUND otherwise). Open needs
  // the session's target to be a ready site or an http(s) URL target (INVALID_INPUT, data.reason 'noTarget').
  // §3.6 (2.65.0): `persona` signs in through the site's login command first (INVALID_INPUT 'noPersona'; TOOL_FAILED
  // with data.reason 'personaLogin' and a PersonaLoginFailure; the recipe's "Run a program?" box when it isn't
  // approved yet); `baseSiteId` adds the base site's view (INVALID_INPUT 'noBase').
  'review.browser.open': method(BrowserOpenParamsSchema, ReviewBrowserSchema, '14.15'),
  // §3.6 (2.65.0): the personas of the session's target site, ids and labels only; none for a URL target.
  'review.browser.personas': method(session, z.array(PersonaSchema).max(PERSONAS_MAX), '14.16'),
  // §3.6 (2.65.0): a side-by-side window's other view goes to the same path and query on its own origin.
  // INVALID_INPUT for a window with one view.
  'review.browser.sync': method(
    z.strictObject({ browserId: id, from: CompareSideSchema }),
    VoidResult,
    '14.16',
  ),
  // A URL the window may not reach is INVALID_INPUT (data.reason 'notCovered', data.host): allow its host first.
  'review.browser.navigate': method(
    z.strictObject({ browserId: id, to: BrowserNavigationSchema }),
    VoidResult,
    '14.15',
  ),
  // `remember` keeps the host for every review window of the session's repository.
  'review.browser.allow': method(
    z.strictObject({ browserId: id, ...BrowserHostSchema.shape, remember: z.boolean() }),
    ReviewBrowserSchema,
    '14.15',
  ),
  'review.browser.hosts': method(
    z.strictObject(byRepository.shape),
    z.array(BrowserHostSchema).max(BROWSER_HOSTS_MAX),
    '14.15',
  ),
  'review.browser.forget': method(
    z.strictObject({ ...byRepository.shape, ...BrowserHostSchema.shape }),
    VoidResult,
    '14.15',
  ),
  // A screenshot of the step (through review.evidence.add's checks) and the console and network since the last one.
  // A side-by-side window (2.65.0) takes both views: `base` holds the base view's, and each capture names its side.
  'review.browser.capture': method(
    z.strictObject({ browserId: id, stepId: ReviewIdSchema }),
    z.object({
      evidence: ReviewEvidenceSchema,
      capture: ReviewCaptureSummarySchema,
      base: z.object({ evidence: ReviewEvidenceSchema, capture: ReviewCaptureSummarySchema }).optional(),
    }),
    '14.15',
  ),
  // The image is checked as evidence is (INVALID_INPUT with an EvidenceReason), shown, and never stored.
  'review.browser.overlay': method(BrowserOverlayParamsSchema, VoidResult, '14.15'),
  'review.browser.close': method(byBrowser, VoidResult, '14.15'),
  'review.browser.list': method(NoParams, z.array(ReviewBrowserSchema).max(BROWSERS_MAX), '14.15'),
  'review.captures.list': method(
    session,
    z.array(ReviewCaptureSummarySchema).max(CAPTURE_LIMITS.perSession),
    '14.15',
  ),
  'review.captures.get': method(byCapture, ReviewCaptureSchema, '14.15'),
  'review.captures.remove': method(byCapture, VoidResult, '14.15'),

  // Capture and snapshot design §8.3, §14 and §16.3 (WP 14.14a, 2.35.0): findings with server-side evidence, filed
  // from a step and kept with their own copy of it. NOT_FOUND for another session's finding as for an unknown one.
  // INVALID_INPUT (data.reason a FINDING_REFUSALS) past FINDINGS_PER_SESSION_MAX, on a superseded session, or past
  // the evidence total. They go with their session, move with its evidence on Update and Start over (RV13), and keep
  // their record, with a null evidenceId or captureId, when that screenshot or capture is removed.
  'review.findings.create': method(FindingCreateSchema, ReviewFindingSchema, '14.14'),
  'review.findings.list': method(
    session,
    z.array(ReviewFindingSummarySchema).max(FINDINGS_PER_SESSION_MAX),
    '14.14',
  ),
  'review.findings.get': method(byFinding, ReviewFindingSchema, '14.14'),
  'review.findings.remove': method(byFinding, VoidResult, '14.14'),
  // What a post would send, exactly, with its hash; nothing is posted. An issue needs the App's Issues permission.
  'review.findings.preview': method(
    z.strictObject({ ...byFinding.shape, as: FindingTargetSchema }),
    FindingPreviewSchema,
    '14.14',
  ),
  // Posts the previewed comment or issue: PREVIEW_REQUIRED (SignOffPreviewRequiredData) when nothing was previewed
  // with that hash, it expired, or what it would post changed; REMOTE_FORBIDDEN when an issue isn't allowed.
  'review.findings.post': method(
    z.strictObject({ ...byFinding.shape, previewHash: Sha256HexSchema }),
    FindingPostedSchema,
    '14.14',
  ),
  // Track database changes (design §14): the session's state, turning it on or off (INVALID_INPUT notTrackable
  // without a local branch database), and a step focused for the first time, whose snapshot it then takes.
  'review.findings.tracking': method(session, FindingTrackingSchema, '14.14'),
  'review.findings.track': method(
    z.strictObject({ ...session.shape, on: z.boolean() }),
    FindingTrackingSchema,
    '14.14',
  ),
  'review.findings.stepStarted': method(
    z.strictObject({ ...session.shape, stepId: ReviewIdSchema }),
    FindingTrackingSchema,
    '14.14',
  ),
} as const;
