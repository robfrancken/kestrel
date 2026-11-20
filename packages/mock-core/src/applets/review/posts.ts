import {
  PREVIEW_TTL_MS,
  SUMMARY_COMMENT_MARKER,
  VERDICT_POSTS,
  repoSlug,
  stepCounts,
  suiteError,
  toSuiteError,
  type Account,
  type ReviewSession,
  type ReviewStep,
  type ReviewSubmission,
  type SubmitPreview,
  type SubmitRecord,
  type SubmitWarning,
  type Verdict,
} from '@suite/contracts';

import { sha256Hex } from '#mock-core/runtime/hash';
import type { MockState } from '#mock-core/runtime/state';
import { appendTimeline } from '#mock-core/runtime/timeline';
import { isGitLab, mockGitHub, nextPostedId, pullKey, pullUrl, recordPosted, repo, shortSha } from './github';
import { leftOut, mockReview, touch } from './sessions';

// Signing off in the mock (review design §3.5): canned but realistic Markdown, the preview hash, then the review, the
// summary comment and the check run (or status) in that order, each recorded as it succeeds. The core writes the real
// Markdown (WP 14.3). Phase 2 (plan §3.1–§3.2): the text names the base and marks carried, re-tested and pull-request
// steps; what is posted lands in the repository's records and reviews, as GitHub keeps them for the gate. Phase 3 (plan
// §3.2.3, §3.3.5): a session whose mode left steps out posts no record; on GitLab the record is a commit status, plus
// the answer to an external status check named like the check, and Request changes withdraws the tester's approval.

const RESULT_TEXT: Record<NonNullable<ReviewStep['result']>, string> = {
  pass: 'Passed',
  fail: 'Failed',
  blocked: 'Blocked',
  na: 'N/A',
};
const VERDICT_TEXT: Record<Verdict, string> = {
  approve: 'Approved',
  requestChanges: 'Changes requested',
  comment: 'Commented',
};

const cell = (text: string): string => text.replace(/[|\\]/g, (c) => `\\${c}`).replace(/\s*\n\s*/g, ' ');

function tally(s: ReviewSession): string {
  const counts = stepCounts(s.steps);
  const na = counts.na > 0 ? ` · ${counts.na} N/A` : '';
  return `${counts.pass} of ${counts.total} passed${na}`;
}

function label(step: ReviewStep): string {
  if (step.addedByTester) return `${cell(step.title)} (added by the tester)`;
  if (step.fromPullRequest) return `${cell(step.title)} (from the pull request)`;
  return cell(step.title);
}

function result(step: ReviewStep): string {
  if (step.result === null) return step.retest ? 'To re-test' : 'Not tested';
  const carried =
    !step.retest && step.previous !== null ? ` (carried from ${shortSha(step.previous.sha)})` : '';
  return `${RESULT_TEXT[step.result]}${carried}`;
}

function table(s: ReviewSession): string {
  const rows = s.steps.map((step) => {
    const evidence =
      step.evidence > 0 ? ` ${step.evidence} screenshot${step.evidence === 1 ? '' : 's'} kept.` : '';
    return `| ${label(step)} | ${result(step)} | ${cell(step.note)}${evidence} |`;
  });
  return ['| Step | Result | Note |', '| --- | --- | --- |', ...rows].join('\n');
}

/** The hidden marker the gate reads the recorded base from (Phase 2 plan §3.2). */
/** As the core writes it (markdown.ts checkMarker): the base JSON-quoted with `<` and `>` escaped, the head bare. */
const marker = (s: ReviewSession): string =>
  `<!-- suite:review-check v1 base=${JSON.stringify(s.baseRef).replace(/</g, '\\u003c').replace(/>/g, '\\u003e')} head=${s.testedSha} -->`;

/** A status's description ends `· base <ref>` when it fits GitHub's 140 characters, as the core's does. */
const statusDescription = (s: ReviewSession): string =>
  `${tally(s)} · base ${s.baseRef}`.length <= 140 ? `${tally(s)} · base ${s.baseRef}` : tally(s);

/** Where the checklist came from (§3.3): the team's file at its base ref, the built-in one, or the tester's own. */
function source(s: ReviewSession): string {
  const { kind, name } = s.checklist;
  if (kind === 'file') return `Checklist: ${name}, from ${s.checklist.source?.ref ?? s.baseRef}`;
  if (kind === 'builtIn') return `Checklist: ${name} (built-in)`;
  return `Checklist: ${name} (added by the tester)`;
}

function contents(
  mock: MockState,
  s: ReviewSession,
  account: Account,
  verdict: Verdict,
  summaryText: string,
) {
  const posts = VERDICT_POSTS[verdict];
  const head = `**${VERDICT_TEXT[verdict]}** · Tested ${shortSha(s.testedSha)} · ${tally(s)}`;
  const problems = s.steps
    .filter((step) => step.result === 'fail' || step.result === 'blocked')
    .map(
      (step) =>
        `- ${RESULT_TEXT[step.result!]}: ${cell(step.title)}${step.note ? ` — ${cell(step.note)}` : ''}`,
    );
  const review = { event: posts.event, body: [head, summaryText, ...problems].filter(Boolean).join('\n\n') };
  const where = `${s.environment.os}${s.environment.browser ? ` · ${s.environment.browser}` : ''}`;
  const record: SubmitRecord =
    (leftOut.get(s) ?? 0) > 0
      ? { kind: 'none' }
      : account.auth === 'token' || account.kind === 'gitlab'
        ? posts.status === null
          ? { kind: 'none' }
          : {
              kind: 'status',
              context: s.checklist.check,
              state: posts.status,
              description: statusDescription(s),
            }
        : {
            kind: 'checkRun',
            name: s.checklist.check,
            conclusion: posts.conclusion,
            title: tally(s),
            summary: `${source(s)} · Base: ${s.baseRef}\n\n${table(s)}\n\nTested by @${account.login} on ${where}.\n${marker(s)}`,
          };
  const existing = mockGitHub(mock).comments.has(pullKey(s.repository, s.number));
  const comment = {
    mode: existing ? ('update' as const) : ('create' as const),
    body: `${SUMMARY_COMMENT_MARKER}\n${head}\n\n${source(s)}\n\n${table(s)}\n\nTested by @${account.login} on ${where}.`,
  };
  const external = repo(mock, s.repository).externalChecks?.includes(s.checklist.check) ?? false;
  const externalCheck =
    account.kind === 'gitlab' && external && posts.status !== null && record.kind !== 'none'
      ? {
          name: s.checklist.check,
          status: posts.status === 'success' ? ('passed' as const) : ('failed' as const),
        }
      : null;
  const unapprove =
    account.kind === 'gitlab' && verdict === 'requestChanges' && s.submissions.at(-1)?.verdict === 'approve';
  return { review, record, comment, externalCheck, unapprove };
}

function warnings(mock: MockState, s: ReviewSession, account: Account): SubmitWarning[] {
  const found: SubmitWarning[] = [];
  if (s.headSha !== s.testedSha) found.push('headMoved');
  if (!repo(mock, s.repository).canPush) found.push('noWriteAccess');
  if (s.mine) found.push('ownPullRequest');
  if (s.steps.some((step) => step.result === null)) found.push('stepsUnanswered');
  if (s.steps.some((step) => step.result === 'blocked')) found.push('blockedSteps');
  if (account.auth === 'token') found.push('tokenNoChecks');
  if (s.currentBaseRef !== s.baseRef) found.push('baseChanged');
  if (s.steps.some((step) => !step.retest && step.previous !== null && step.result !== null))
    found.push('carriedSteps');
  if ((leftOut.get(s) ?? 0) > 0) found.push('partialChecklist');
  return found;
}

/** The preview hash: what is posted, on which tested commit, as seen at which head (so acknowledging is tied to it). */
const hashOf = (s: ReviewSession, posted: ReturnType<typeof contents>): Promise<string> =>
  sha256Hex(JSON.stringify({ testedSha: s.testedSha, headSha: s.headSha, ...posted }));

export async function previewSignOff(
  mock: MockState,
  s: ReviewSession,
  account: Account,
  verdict: Verdict,
  summaryText: string,
): Promise<SubmitPreview> {
  const posted = contents(mock, s, account, verdict, summaryText);
  const { review, record, comment, externalCheck, unapprove } = posted;
  const previewHash = await hashOf(s, posted);
  mockReview(mock).previews.set(s.id, {
    hash: previewHash,
    verdict,
    summary: summaryText,
    at: mock.now().getTime(),
  });
  return {
    previewHash,
    testedSha: s.testedSha,
    headSha: s.headSha,
    review,
    record,
    comment,
    warnings: [...warnings(mock, s, account), ...(unapprove ? (['approvalWithdrawn'] as const) : [])],
    externalCheck,
    unapprove,
  };
}

/** Posts the parts `submission` still lacks, in order; a failure leaves it partial with that error. */
const REVIEW_STATE = {
  approve: 'APPROVED',
  requestChanges: 'CHANGES_REQUESTED',
  comment: 'COMMENTED',
} as const satisfies Record<Verdict, string>;

function postParts(
  mock: MockState,
  s: ReviewSession,
  submission: ReviewSubmission,
  posted: ReturnType<typeof contents>,
  login: string,
): void {
  const url = pullUrl(s.repository, s.number);
  const key = pullKey(s.repository, s.number);
  const github = mockGitHub(mock);
  try {
    if (submission.review === null) {
      const id = nextPostedId(mock);
      // GitLab has no review object: the approval (or the note) stands for it.
      submission.review = {
        id,
        url: isGitLab(s.repository) ? `${url}#note_${id}` : `${url}#pullrequestreview-${id}`,
      };
      const state = REVIEW_STATE[submission.verdict];
      recordPosted(mock, s.repository, { review: { number: s.number, sha: submission.sha, login, state } });
    }
    if (submission.comment === null) {
      const comment = github.comments.get(key) ?? { id: nextPostedId(mock), url: '' };
      comment.url = `${url}#issuecomment-${comment.id}`;
      github.comments.set(key, comment);
      submission.comment = { ...comment };
    }
    if (submission.record === null && posted.record.kind !== 'none') {
      if (posted.record.kind === 'checkRun' && s.number === 131 && !github.failedCheckRuns.has(key)) {
        github.failedCheckRuns.add(key);
        throw suiteError('REMOTE_FORBIDDEN', 'Resource not accessible by integration', {
          data: { reason: 'permission' },
          detail: 'Resource not accessible by integration',
        });
      }
      const id = nextPostedId(mock);
      submission.record =
        posted.record.kind === 'checkRun'
          ? { kind: 'checkRun', id, url: `https://${s.repository.host}/${repoSlug(s.repository)}/runs/${id}` }
          : { kind: 'status', id, url: null };
      if (posted.externalCheck !== null) submission.external = { id: nextPostedId(mock), url: null };
      const conclusion = posted.record.kind === 'checkRun' ? posted.record.conclusion : posted.record.state;
      recordPosted(mock, s.repository, {
        record: {
          sha: submission.sha,
          kind: posted.record.kind,
          name: posted.record.kind === 'checkRun' ? posted.record.name : posted.record.context,
          conclusion,
          base: s.baseRef,
          thisApp: true,
        },
      });
    }
    submission.state = 'posted';
    submission.error = null;
  } catch (error) {
    submission.state = 'partial';
    submission.error = toSuiteError(error);
  }
}

// What each submission posted, so Retry the rest posts the same text.
const postedContents = new WeakMap<ReviewSubmission, ReturnType<typeof contents>>();

export async function postSignOff(
  mock: MockState,
  s: ReviewSession,
  account: Account,
  params: { previewHash: string; acknowledge?: 'headMoved'[] } | { retry: string },
): Promise<ReviewSubmission> {
  let submission: ReviewSubmission;
  if ('retry' in params) {
    const found = s.submissions.find((sub) => sub.id === params.retry);
    if (!found) throw suiteError('NOT_FOUND', `Submission ${params.retry} not found`);
    if (found.state === 'posted') return structuredClone(found);
    submission = found;
    postParts(mock, s, submission, postedContents.get(found)!, account.login);
  } else {
    const preview = mockReview(mock).previews.get(s.id);
    if (!preview || preview.hash !== params.previewHash)
      throw suiteError('PREVIEW_REQUIRED', 'Preview the sign-off first', { data: { reason: 'missing' } });
    if (mock.now().getTime() - preview.at > PREVIEW_TTL_MS)
      throw suiteError('PREVIEW_REQUIRED', 'The preview is too old: preview it again', {
        data: { reason: 'expired' },
      });
    const posted = contents(mock, s, account, preview.verdict, preview.summary);
    const hash = await hashOf(s, posted);
    if (hash !== preview.hash)
      throw suiteError('PREVIEW_REQUIRED', 'The sign-off changed since its preview', {
        data: { reason: 'mismatch' },
      });
    if (s.headSha !== s.testedSha && !params.acknowledge?.includes('headMoved'))
      throw suiteError('REVIEW_STALE', `New commits since ${shortSha(s.testedSha)}`, {
        data: { testedSha: s.testedSha, headSha: s.headSha },
      });
    submission = {
      id: mock.id(),
      sessionId: s.id,
      verdict: preview.verdict,
      sha: s.testedSha,
      state: 'partial',
      review: null,
      record: null,
      comment: null,
      error: null,
      at: mock.iso(),
      external: null,
      unapproved: null,
    };
    postedContents.set(submission, posted);
    s.submissions.push(submission);
    postParts(mock, s, submission, posted, account.login);
  }
  if (submission.state === 'posted') s.state = 'submitted';
  touch(mock, s, submission.state === 'posted' ? 'submitted' : 'updated');
  if (s.projectId !== null) recordSignOff(mock, s, submission);
  return structuredClone(submission);
}

function recordSignOff(mock: MockState, s: ReviewSession, submission: ReviewSubmission): void {
  const counts = stepCounts(s.steps);
  const target = `${repoSlug(s.repository)}#${s.number}@${shortSha(submission.sha)}`;
  appendTimeline(mock, {
    projectId: s.projectId!,
    environmentKey: s.environmentKey,
    applet: 'review',
    kind: 'reviewSignOff',
    outcome: submission.state === 'posted' ? 'ok' : 'failed',
    summary: `${VERDICT_TEXT[submission.verdict]} ${target} · ${tally(s)}`,
    targetRef: target,
    rung: null,
    rungSource: null,
    link: null,
    data: {
      repository: s.repository,
      number: s.number,
      sha: submission.sha,
      verdict: submission.verdict,
      passed: counts.pass,
      failed: counts.fail,
      blocked: counts.blocked,
      na: counts.na,
      checkName: s.checklist.check,
      reviewUrl: submission.review?.url ?? null,
      baseRef: s.baseRef,
      carried: s.steps.filter((step) => !step.retest && step.previous !== null && step.result !== null)
        .length,
    },
  });
}
