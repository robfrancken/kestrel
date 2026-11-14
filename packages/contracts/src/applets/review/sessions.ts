import { z } from 'zod';

import { LOGIN_MAX } from '#contracts/accounts';
import { SuiteErrorSchema, type SuiteError } from '#contracts/errors';
import { SiteImageDigestSchema, SiteImageReferenceSchema } from '#contracts/oci-image';
import { EnvironmentKeySchema } from '#contracts/projects';
import { CAPTURE_LIMITS } from './captures';
import { PULL_CHECKBOXES_MAX } from './checkboxes';
import { EVIDENCE_PER_SESSION_MAX } from './evidence';
import {
  CheckNameSchema,
  REVIEW_LIMITS,
  ReviewChecklistStepSchema,
  ReviewIdSchema,
  ReviewRoleSchema,
  StepTitleSchema,
  type ReviewChecklistStep,
  type ReviewRole,
} from './checklists';
import {
  CharterSchema,
  ExploreMinutesSchema,
  ExploreStateSchema,
  type ExploreMinutes,
  type ExploreState,
} from './explore';
import { GitRefNameSchema, GitShaSchema, PullNumberSchema, RepoRefSchema, type RepoRef } from './repos';
import { ExtraStepSchema } from './suggest';

// Review design §3.3 and §3.5: a test session pins the pull request's head as the tested commit, snapshots its
// checklist, and records a result and a note per step. Sessions are the tester's working copy; once posted, GitHub is
// authoritative.

export const STEP_RESULTS = ['pass', 'fail', 'blocked', 'na'] as const;
export type StepResult = (typeof STEP_RESULTS)[number];

export const VERDICTS = ['approve', 'requestChanges', 'comment'] as const;
export type Verdict = (typeof VERDICTS)[number];

export const REVIEW_SESSION_STATES = ['open', 'submitted', 'superseded'] as const;
export type ReviewSessionState = (typeof REVIEW_SESSION_STATES)[number];

/**
 * Review Phase 2 plan §3.1: how the head relates to the tested commit, as GitHub's compare says. Only `ahead` with a
 * complete file list lets results carry over; anything else (a force-push, a 404, too many files) re-tests every step.
 */
export const COMPARISON_STATUSES = ['ahead', 'behind', 'diverged', 'identical', 'unknown'] as const;
export type ComparisonStatus = (typeof COMPARISON_STATUSES)[number];
/** GitHub lists at most 300 files of a comparison; `truncated` says it stopped there. */
export const COMPARE_FILES_MAX = 300;
export const COMPARE_PATH_MAX = 1_024;

/** A session's steps: its checklist's, the pull request's checkboxes (Phase 2) and the tester's own. */
export const SESSION_STEPS_MAX = 2 * REVIEW_LIMITS.steps + PULL_CHECKBOXES_MAX;

export const NOTE_MAX = 4_000;
export const SUMMARY_MAX = 4_000;
/** The most sign-offs a session keeps, and the most sessions review.sessions.list returns (newest first). */
export const SUBMISSIONS_MAX = 100;
export const SESSIONS_LIST_MAX = 500;
/** A pull request's title and a URL as a code host reports them. */
export const PULL_TITLE_MAX = 1_024;
export const URL_MAX = 2_048;

/**
 * Where the tester tests. beyond spec §3.6: a branch site is found by its branch (`pr-<n>`) through
 * sites.branches.get, because the run is applied in sites' own dialog and review never holds its run id; `siteId` is
 * null until the run has made the site. 2.74.0 (images.ts): or the image CI built from the tested commit, by digest,
 * run as an image site (`siteId` null until sites.runImage's run has made it).
 */
export type ReviewTarget =
  | { kind: 'none' }
  | { kind: 'url'; url: string }
  | { kind: 'site'; branch: string; siteId: string | null }
  | { kind: 'image'; reference: string; digest: string; siteId: string | null };

/**
 * Which checklist a session starts with: one from the base branch's file, the built-in one, or typed-in steps. Review
 * Phase 3 plan §3.2.1: or an exploratory session, with a charter and a time box.
 */
export type ChecklistChoice =
  | { kind: 'file'; id: string }
  | { kind: 'builtIn' }
  | { kind: 'adhoc'; name: string; steps: string[] }
  | { kind: 'explore'; charter: string; minutes: ExploreMinutes };

/** The OS (filled in by the core) and the browser (chosen by the tester, remembered by the UI). */
export interface ReviewEnvironment {
  os: string;
  browser: string | null;
}

/** The checklist a session snapshotted when it started; later edits to the file don't change it. */
export interface SessionChecklist {
  kind: ChecklistChoice['kind'];
  id: string | null; // the file checklist's id; null for built-in and ad-hoc ones
  name: string;
  check: string; // the check run's (or status's) name
  source: { ref: string; sha: string } | null; // the base ref and blob the file was read at
}

/**
 * A step with its result. `addedByTester` marks the steps the tester typed (an ad-hoc checklist's and the extra
 * ones): everything posted labels them *Added by the tester*, and names the checklist's source: the team's file at
 * its base ref, the built-in checklist, or the tester's own (§3.3).
 *
 * Review Phase 2 plan §3.1, §3.4 and §3.6: `fromPullRequest` marks a step read from the pull request's own `- [ ]`
 * lines (posted under *From the pull request*). After Update, `previous` is the step's result at the older commit: a
 * step with `retest` lost it and must be tested again; one without kept it ("carried from 3f2a1c0"). `evidence` counts
 * its screenshots. All four default, so a Phase 1 step parses.
 */
export interface ReviewStep extends ReviewChecklistStep {
  addedByTester: boolean;
  fromPullRequest: boolean;
  retest: boolean;
  previous: { sha: string; result: StepResult; note: string } | null;
  evidence: number;
  /** Review Phase 3 plan §3.1.6: how many review-window captures it has. Defaults to 0. */
  captures: number;
  result: StepResult | null;
  note: string;
  /** Plan §3.2.4 (2.71.0): a tester's step added from an AI suggestion, posted "(suggested)". Absent otherwise. */
  suggested?: boolean;
}

export interface StepCounts {
  total: number;
  pass: number;
  fail: number;
  blocked: number;
  na: number;
}

/** What was posted for one sign-off. Each part is null until it is posted. */
export interface ReviewSubmission {
  id: string;
  sessionId: string;
  verdict: Verdict;
  sha: string; // the tested commit it was posted on
  state: 'posted' | 'partial';
  review: { id: string; url: string } | null;
  record: { kind: 'checkRun' | 'status'; id: string; url: string | null } | null; // null for Comment only
  comment: { id: string; url: string } | null;
  /** Review Phase 3 plan §3.3.5: GitLab's external status check it answered, when the project has one. */
  external: { id: string; url: string | null } | null;
  /**
   * GitLab's Request changes: whether the tester's approval was withdrawn. Null when the preview asked for none; false
   * until that call succeeds, so Retry the rest makes it.
   */
  unapproved: boolean | null;
  error: SuiteError | null; // why a partial submission stopped; Retry the rest posts the missing parts
  at: string;
}

export interface ReviewSession {
  id: string;
  repository: RepoRef;
  number: number;
  title: string;
  author: string; // the pull request's author's login
  mine: boolean; // the signed-in account opened the pull request: GitHub refuses its approval
  baseRef: string; // the base the session was tested against: its checklist came from there (RV4)
  currentBaseRef: string; // the base as last seen; differs from baseRef when the pull request was retargeted
  testedSha: string; // the head when the session started: every result is about this commit
  headSha: string; // the head as last seen; differs from testedSha when someone pushed since
  checklist: SessionChecklist;
  steps: ReviewStep[];
  target: ReviewTarget;
  environment: ReviewEnvironment;
  projectId: string | null;
  environmentKey: string | null;
  state: ReviewSessionState;
  submissions: ReviewSubmission[]; // oldest first
  /** The session Update started this one from, at which commit, and what the comparison found (null otherwise). */
  updatedFrom: { sessionId: string; sha: string; comparison: ComparisonStatus } | null;
  /** Review Phase 3 plan §3.2.3: whose steps it kept (stepsForMode); `qa` for a Phase 2 session. */
  mode: ReviewRole;
  /** Review Phase 3 plan §3.2.1: an exploratory session's charter and timer; null for a checklist session. */
  explore: ExploreState | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * review.sessions.compare (Phase 2 plan §3.1): what changed between the tested commit and the head, and the steps
 * Update would mark to re-test, so the banner says exactly what Update does.
 */
export interface SessionComparison {
  testedSha: string;
  headSha: string;
  status: ComparisonStatus;
  aheadBy: number | null;
  files: string[]; // changed paths (both names of a rename), at most COMPARE_FILES_MAX
  truncated: boolean;
  baseChanged: boolean;
  retest: string[]; // step ids
}

export interface ReviewSessionSummary {
  id: string;
  repository: RepoRef;
  number: number;
  title: string;
  testedSha: string;
  headSha: string;
  state: ReviewSessionState;
  verdict: Verdict | null; // the latest submission's
  counts: StepCounts;
  createdAt: string;
  updatedAt: string;
}

/** Why a verdict can't be chosen (§3.5): the finish dialog explains each. */
export type VerdictBlock = 'ownPullRequest' | 'stepsUnanswered' | 'stepsFailed' | 'baseChanged' | 'headMoved';

/**
 * §3.5: Approve needs every step answered, none failed, and someone else's pull request; Request changes needs
 * someone else's pull request; Comment only is always offered. Null when the verdict can be chosen. Phase 2 plan §3.2:
 * Approve also needs the base the session was tested against; a retargeted pull request is updated first. Phase 3
 * plan §3.3.4: where the code host binds an approval to the head (GitLab, `approvalPinnedToHead`), Approve also needs
 * the head the session tested.
 */
export function verdictBlocks(
  session: Pick<ReviewSession, 'mine' | 'steps'> &
    Partial<Pick<ReviewSession, 'baseRef' | 'currentBaseRef' | 'testedSha' | 'headSha'>>,
  options: { approvalPinnedToHead?: boolean } = {},
): Record<Verdict, VerdictBlock | null> {
  const own = session.mine ? 'ownPullRequest' : null;
  const retargeted =
    session.baseRef !== undefined &&
    session.currentBaseRef !== undefined &&
    session.baseRef !== session.currentBaseRef;
  const moved =
    options.approvalPinnedToHead === true &&
    session.testedSha !== undefined &&
    session.headSha !== undefined &&
    session.testedSha !== session.headSha;
  const approve =
    own ??
    (retargeted ? 'baseChanged' : null) ??
    (moved ? 'headMoved' : null) ??
    (session.steps.some((step) => step.result === 'fail')
      ? 'stepsFailed'
      : session.steps.some((step) => step.result === null)
        ? 'stepsUnanswered'
        : null);
  return { approve, requestChanges: own, comment: null };
}

export function stepCounts(steps: readonly Pick<ReviewStep, 'result'>[]): StepCounts {
  const count = (result: StepResult) => steps.filter((step) => step.result === result).length;
  return {
    total: steps.length,
    pass: count('pass'),
    fail: count('fail'),
    blocked: count('blocked'),
    na: count('na'),
  };
}

export const StepResultSchema = z.enum(STEP_RESULTS);
export const VerdictSchema = z.enum(VERDICTS);
export const ReviewSessionStateSchema = z.enum(REVIEW_SESSION_STATES);
export const ComparisonStatusSchema = z.enum(COMPARISON_STATUSES);

const label = z.string().trim().min(1).max(80);
/** An IPv4 address as a dotted quad: each octet 0–255, with no leading zero. */
const IPV4 = '(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)(?:\\.(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)){3}';
const LABEL = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
/**
 * Review Phase 3 (contract review of #342): a host as a DNS name, a dotted-quad IPv4 address or a bracketed IPv6 one.
 * A name whose last label is all digits or `0x…` is refused, so `2130706433`, `0x7f.1`, `127.1` and `0177.0.0.1`
 * (other spellings of 127.0.0.1) can't pass as names. Lowercase; URLs match it case-insensitively.
 */
export const HOST_PATTERN_SOURCE = `(?:(?:${LABEL}\\.)*(?!\\d+(?![a-z0-9-]))(?!0x[0-9a-f]*(?![a-z0-9-]))${LABEL}|${IPV4}|\\[[0-9a-f:.]{2,45}\\])`;
const TARGET_URL = new RegExp(`^https?:\\/\\/${HOST_PATTERN_SOURCE}(?::\\d{1,5})?(?:[/?#]\\S*)?$`, 'i');

/**
 * An http(s) URL, as the tester typed it. Never with a user name or password: the target is posted to the pull
 * request (§3.5, §3.13). Opened by main only when it is https or loopback (§3.1).
 */
export const TargetUrlSchema = z.string().trim().max(2048).regex(TARGET_URL);

export const ReviewTargetSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('none') }),
  z.object({ kind: z.literal('url'), url: TargetUrlSchema }),
  z.object({ kind: z.literal('site'), branch: GitRefNameSchema, siteId: z.string().nullable() }),
  z.object({
    kind: z.literal('image'),
    reference: SiteImageReferenceSchema,
    digest: SiteImageDigestSchema,
    siteId: z.string().nullable(),
  }),
]);

export const ChecklistChoiceSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('file'), id: ReviewIdSchema }),
  z.object({ kind: z.literal('builtIn') }),
  z.object({
    kind: z.literal('adhoc'),
    name: label,
    steps: z.array(StepTitleSchema).min(1).max(REVIEW_LIMITS.steps),
  }),
  z.object({ kind: z.literal('explore'), charter: CharterSchema, minutes: ExploreMinutesSchema }),
]);

export const ReviewEnvironmentSchema = z.object({ os: label, browser: label.nullable() });

export const SessionChecklistSchema = z.object({
  kind: z.enum(['file', 'builtIn', 'adhoc', 'explore']),
  id: ReviewIdSchema.nullable(),
  name: z.string().min(1).max(REVIEW_LIMITS.checklistName),
  check: CheckNameSchema,
  source: z.object({ ref: GitRefNameSchema, sha: z.string() }).nullable(),
});

export const ReviewStepSchema = z.object({
  ...ReviewChecklistStepSchema.shape,
  addedByTester: z.boolean(),
  fromPullRequest: z.boolean().default(false),
  retest: z.boolean().default(false),
  previous: z
    .object({ sha: GitShaSchema, result: StepResultSchema, note: z.string().max(NOTE_MAX) })
    .nullable()
    .default(null),
  evidence: z.number().int().min(0).max(EVIDENCE_PER_SESSION_MAX).default(0),
  captures: z.number().int().min(0).max(CAPTURE_LIMITS.perSession).default(0),
  result: StepResultSchema.nullable(),
  note: z.string().max(NOTE_MAX),
  suggested: z.boolean().optional(),
});

const count = z.number().int().nonnegative();
export const StepCountsSchema = z.object({
  total: count,
  pass: count,
  fail: count,
  blocked: count,
  na: count,
});

export const ReviewSubmissionSchema = z.object({
  id: z.string(),
  sessionId: z.string(),
  verdict: VerdictSchema,
  sha: GitShaSchema,
  state: z.enum(['posted', 'partial']),
  review: z.object({ id: z.string(), url: z.string().max(URL_MAX) }).nullable(),
  record: z
    .object({ kind: z.enum(['checkRun', 'status']), id: z.string(), url: z.string().max(URL_MAX).nullable() })
    .nullable(),
  comment: z.object({ id: z.string(), url: z.string().max(URL_MAX) }).nullable(),
  error: SuiteErrorSchema.nullable(),
  at: z.string(),
  external: z
    .object({ id: z.string().max(256), url: z.string().max(URL_MAX).nullable() })
    .nullable()
    .default(null),
  unapproved: z.boolean().nullable().default(null),
});

export const ReviewSessionSchema = z.object({
  id: z.string(),
  repository: RepoRefSchema,
  number: PullNumberSchema,
  title: z.string().max(PULL_TITLE_MAX),
  author: z.string().max(LOGIN_MAX),
  mine: z.boolean(),
  baseRef: GitRefNameSchema,
  currentBaseRef: GitRefNameSchema,
  testedSha: GitShaSchema,
  headSha: GitShaSchema,
  checklist: SessionChecklistSchema,
  steps: z.array(ReviewStepSchema).max(SESSION_STEPS_MAX),
  target: ReviewTargetSchema,
  environment: ReviewEnvironmentSchema,
  projectId: z.string().nullable(),
  environmentKey: EnvironmentKeySchema.nullable(),
  state: ReviewSessionStateSchema,
  submissions: z.array(ReviewSubmissionSchema).max(SUBMISSIONS_MAX),
  updatedFrom: z
    .object({ sessionId: z.string().max(256), sha: GitShaSchema, comparison: ComparisonStatusSchema })
    .nullable(),
  mode: ReviewRoleSchema.default('qa'),
  explore: ExploreStateSchema.nullable().default(null),
  createdAt: z.string(),
  updatedAt: z.string(),
});

/** A changed path as GitHub's compare names it: repository-relative, one line, no control characters. */
const ComparePathSchema = z
  .string()
  .min(1)
  .max(COMPARE_PATH_MAX)
  .refine((path) => !/\p{Cc}/u.test(path), 'No control characters');

export const SessionComparisonSchema = z.object({
  testedSha: GitShaSchema,
  headSha: GitShaSchema,
  status: ComparisonStatusSchema,
  aheadBy: z.number().int().nonnegative().nullable(),
  files: z.array(ComparePathSchema).max(COMPARE_FILES_MAX),
  truncated: z.boolean(),
  baseChanged: z.boolean(),
  retest: z.array(ReviewIdSchema).max(SESSION_STEPS_MAX),
});

export const ReviewSessionSummarySchema = z.object({
  id: z.string(),
  repository: RepoRefSchema,
  number: PullNumberSchema,
  title: z.string().max(PULL_TITLE_MAX),
  testedSha: GitShaSchema,
  headSha: GitShaSchema,
  state: ReviewSessionStateSchema,
  verdict: VerdictSchema.nullable(),
  counts: StepCountsSchema,
  createdAt: z.string(),
  updatedAt: z.string(),
});

/**
 * review.sessions.update's patch. `extraSteps` replaces the tester's own steps (ids from the titles): titles they
 * typed, or (2.71.0) suggestions they added, each with its detail and marked `suggested`.
 */
export const SessionPatchSchema = z.strictObject({
  target: ReviewTargetSchema.optional(),
  environment: z.strictObject({ browser: label.nullable() }).optional(),
  extraSteps: z.array(ExtraStepSchema).max(REVIEW_LIMITS.steps).optional(),
});
