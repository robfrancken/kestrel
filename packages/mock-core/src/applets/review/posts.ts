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
import { mockGitHub, nextPostedId, pullKey, pullUrl, repo } from './github';
import { mockReview, touch } from './sessions';

// Signing off in the mock (review design §3.5): canned but realistic Markdown, the preview hash, then the review, the
// summary comment and the check run (or status) in that order, each recorded as it succeeds. The core writes the real
// Markdown (WP 14.3).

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

const short = (sha: string): string => sha.slice(0, 7);
const cell = (text: string): string => text.replace(/[|\\]/g, (c) => `\\${c}`).replace(/\s*\n\s*/g, ' ');

function tally(s: ReviewSession): string {
  const counts = stepCounts(s.steps);
  const na = counts.na > 0 ? ` · ${counts.na} N/A` : '';
  return `${counts.pass} of ${counts.total} passed${na}`;
}

function table(s: ReviewSession): string {
  const rows = s.steps.map((step) => {
    const title = step.addedByTester ? `${cell(step.title)} (added by the tester)` : cell(step.title);
    return `| ${title} | ${step.result === null ? 'Not tested' : RESULT_TEXT[step.result]} | ${cell(step.note)} |`;
  });
  return ['| Step | Result | Note |', '| --- | --- | --- |', ...rows].join('\n');
}

/** Where the checklist came from (§3.3): the team's file at its base ref, the built-in one, or the tester's own. */
function source(s: ReviewSession): string {
  const { kind, name } = s.checklist;
  if (kind === 'file') return `Checklist: ${name}, from ${s.checklist.source?.ref ?? s.baseRef}`;
  if (kind === 'builtIn') return `Checklist: ${name} (built in)`;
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
  const head = `**${VERDICT_TEXT[verdict]}** · Tested ${short(s.testedSha)} · ${tally(s)}`;
  const problems = s.steps
    .filter((step) => step.result === 'fail' || step.result === 'blocked')
    .map(
      (step) =>
        `- ${RESULT_TEXT[step.result!]}: ${cell(step.title)}${step.note ? ` — ${cell(step.note)}` : ''}`,
    );
  const review = { event: posts.event, body: [head, summaryText, ...problems].filter(Boolean).join('\n\n') };
  const where = `${s.environment.os}${s.environment.browser ? ` · ${s.environment.browser}` : ''}`;
  const record: SubmitRecord =
    account.auth === 'token'
      ? posts.status === null
        ? { kind: 'none' }
        : { kind: 'status', context: s.checklist.check, state: posts.status, description: tally(s) }
      : {
          kind: 'checkRun',
          name: s.checklist.check,
          conclusion: posts.conclusion,
          title: tally(s),
          summary: `${source(s)}\n\n${table(s)}\n\nTested by @${account.login} on ${where}.`,
        };
  const existing = mockGitHub(mock).comments.has(pullKey(s.repository, s.number));
  const comment = {
    mode: existing ? ('update' as const) : ('create' as const),
    body: `${SUMMARY_COMMENT_MARKER}\n${head}\n\n${source(s)}\n\n${table(s)}\n\nTested by @${account.login} on ${where}.`,
  };
  return { review, record, comment };
}

function warnings(mock: MockState, s: ReviewSession, account: Account): SubmitWarning[] {
  const found: SubmitWarning[] = [];
  if (s.headSha !== s.testedSha) found.push('headMoved');
  if (!repo(mock, s.repository).canPush) found.push('noWriteAccess');
  if (s.mine) found.push('ownPullRequest');
  if (s.steps.some((step) => step.result === null)) found.push('stepsUnanswered');
  if (s.steps.some((step) => step.result === 'blocked')) found.push('blockedSteps');
  if (account.auth === 'token') found.push('tokenNoChecks');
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
  const { review, record, comment } = contents(mock, s, account, verdict, summaryText);
  const previewHash = await hashOf(s, { review, record, comment });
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
    warnings: warnings(mock, s, account),
  };
}

/** Posts the parts `submission` still lacks, in order; a failure leaves it partial with that error. */
function postParts(
  mock: MockState,
  s: ReviewSession,
  submission: ReviewSubmission,
  posted: ReturnType<typeof contents>,
): void {
  const url = pullUrl(s.repository, s.number);
  const key = pullKey(s.repository, s.number);
  const github = mockGitHub(mock);
  try {
    if (submission.review === null) {
      const id = nextPostedId(mock);
      submission.review = { id, url: `${url}#pullrequestreview-${id}` };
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
    postParts(mock, s, submission, postedContents.get(found)!);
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
      throw suiteError('REVIEW_STALE', `New commits since ${short(s.testedSha)}`, {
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
    };
    postedContents.set(submission, posted);
    s.submissions.push(submission);
    postParts(mock, s, submission, posted);
  }
  if (submission.state === 'posted') s.state = 'submitted';
  touch(mock, s, submission.state === 'posted' ? 'submitted' : 'updated');
  if (s.projectId !== null) recordSignOff(mock, s, submission);
  return structuredClone(submission);
}

function recordSignOff(mock: MockState, s: ReviewSession, submission: ReviewSubmission): void {
  const counts = stepCounts(s.steps);
  const target = `${repoSlug(s.repository)}#${s.number}@${short(submission.sha)}`;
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
    },
  });
}
