import {
  PREVIEW_TTL_MS,
  SUMMARY_COMMENT_MARKER,
  suiteError,
  toSuiteError,
  verdictBlocks,
  type Account,
  type ReviewSession,
  type ReviewSubmission,
  type SubmitPreview,
  type SubmitWarning,
  type Verdict,
} from '@suite/contracts';

import { sha256 } from '#core/files/hash-cache';
import type { ReviewPostedText, ReviewSessionRow, ReviewSubmissionRow } from '#core/store/types';
import { requireHost, sameLogin, type ReviewDeps } from './deps';
import type { HostingApi } from './hosting/api';
import { isCarried, shortSha, signOffText } from './markdown';
import { pullSubmissions, type Sessions } from './sessions';
import { signOffEvent } from './timeline';

// Review design §3.5: signing off. The preview returns exactly what will be posted with the SHA-256 of its JSON, the
// tested and head commits included, so acknowledging a moved head is tied to the head the user saw. Posting rebuilds
// the text and refuses PREVIEW_REQUIRED when anything changed, and REVIEW_STALE when the head moved unacknowledged.
// Each preview posts once. The parts go in order (review, summary comment, then check run or commit status), each
// recorded as it succeeds; a failure leaves the submission partial with its error, and Retry the rest posts only the
// missing parts, from the text stored with it, so it also works after a restart. No ladder class: a sign-off touches
// no environment (§3.11); the user's own press after the preview is the guard.

export interface SubmitPostParams {
  sessionId: string;
  previewHash?: string;
  acknowledge?: 'headMoved'[];
  retry?: string;
}

export interface Submit {
  preview(
    params: { sessionId: string; verdict: Verdict; summary: string },
    signal: AbortSignal,
  ): Promise<SubmitPreview>;
  post(params: SubmitPostParams, signal: AbortSignal): Promise<ReviewSubmission>;
}

interface Preview {
  hash: string;
  verdict: Verdict;
  summary: string;
  at: number;
}

/** The text a sign-off posts, with the comment's mode and the hash that binds the preview to it. */
interface Composed {
  posted: ReviewPostedText;
  mode: 'create' | 'update';
  hash: string;
}

const hashOf = (session: ReviewSession, posted: ReviewPostedText, mode: 'create' | 'update'): string =>
  sha256(
    Buffer.from(
      JSON.stringify({
        testedSha: session.testedSha,
        headSha: session.headSha,
        review: posted.review,
        record: posted.record,
        comment: { mode, body: posted.comment.body },
      }),
      'utf8',
    ),
  );

/**
 * INVALID_INPUT (data.reason: the VerdictBlock) for a verdict verdictBlocks refuses for this session; on a host that
 * pins an approval to the head, that includes Approve on a moved head (Phase 3 plan §3.3.4).
 */
function refuseBlocked(session: ReviewSession, verdict: Verdict, api: HostingApi): void {
  const block = verdictBlocks(session, { approvalPinnedToHead: api.capabilities.approvalPinnedToHead })[
    verdict
  ];
  if (block !== null)
    throw suiteError('INVALID_INPUT', `This session can't be signed off with ${verdict}`, {
      data: { reason: block },
    });
}

export function createSubmit(deps: ReviewDeps, sessions: Sessions): Submit {
  const { store } = deps;
  const previews = new Map<string, Preview>();
  /** Submissions being posted: a second Retry the rest while one runs waits for it instead of posting again. */
  const posting = new Map<string, Promise<ReviewSubmission>>();

  /** The tester's earlier sign-offs on the pull request, across its sessions, newest first. */
  const history = (row: ReviewSessionRow) =>
    pullSubmissions(store, row)
      .map(({ stored }) => stored.submission)
      .filter((submission) => submission.state === 'posted')
      .reverse();

  /** Refreshes the head, finds the tester's summary comment and builds the text, as GitHub has things now. */
  async function compose(
    row: ReviewSessionRow,
    account: Account,
    verdict: Verdict,
    summary: string,
    signal: AbortSignal,
  ): Promise<Composed & { session: ReviewSession }> {
    const api = deps.hosting(account.kind);
    const fresh = await sessions.refreshHead(row, account, signal);
    const existing = await api.findMarkedComment(
      account.id,
      fresh.repository,
      fresh.number,
      SUMMARY_COMMENT_MARKER,
      account.login,
      signal,
    );
    const session = sessions.view(fresh);
    const posted = signOffText({
      session,
      account,
      verdict,
      summary,
      history: history(fresh),
      capabilities: api.capabilities,
    });
    const mode = existing ? 'update' : 'create';
    return { session, posted, mode, hash: hashOf(session, posted, mode) };
  }

  /** Posts what `stored` still lacks, in order, recording each part as it succeeds. */
  async function postParts(
    row: ReviewSessionRow,
    account: Account,
    stored: ReviewSubmissionRow,
    signal: AbortSignal,
  ): Promise<ReviewSubmission> {
    const { posted } = stored;
    const submission = structuredClone(stored.submission);
    const { repository, number } = row;
    const api = deps.hosting(account.kind);
    try {
      if (submission.review === null) {
        const item = await api.createReview(
          account.id,
          repository,
          number,
          { commitId: submission.sha, event: posted.review.event, body: posted.review.body },
          signal,
        );
        submission.review = { id: item.id, url: item.url ?? '' };
        store.reviewSubmissions.update(submission);
      }
      if (submission.comment === null) {
        // Found again: it may have been made, or deleted, since the preview.
        const existing = await api.findMarkedComment(
          account.id,
          repository,
          number,
          SUMMARY_COMMENT_MARKER,
          account.login,
          signal,
        );
        submission.comment = await api.upsertComment(
          account.id,
          repository,
          number,
          { id: existing?.id ?? null, body: posted.comment.body },
          signal,
        );
        store.reviewSubmissions.update(submission);
      }
      const { record } = posted;
      if (submission.record === null && record.kind !== 'none') {
        const detailsUrl = submission.comment.url;
        const item =
          record.kind === 'checkRun'
            ? await api.createCheckRun(
                account.id,
                repository,
                {
                  name: record.name,
                  headSha: submission.sha,
                  conclusion: record.conclusion,
                  title: record.title,
                  summary: record.summary,
                  detailsUrl,
                },
                signal,
              )
            : await api.createStatus(
                account.id,
                repository,
                submission.sha,
                {
                  context: record.context,
                  state: record.state,
                  description: record.description,
                  targetUrl: detailsUrl,
                },
                signal,
              );
        submission.record = { kind: record.kind, id: item.id, url: item.url };
      }
      submission.state = 'posted';
      submission.error = null;
    } catch (error) {
      submission.state = 'partial';
      submission.error = toSuiteError(error);
      deps.logger.warn('A review sign-off stopped part way', {
        sessionId: row.id,
        submissionId: submission.id,
        code: submission.error.code,
      });
    }
    store.reviewSubmissions.update(submission);

    // Read again: the session may have been started over while GitHub answered; it stays superseded then.
    const current = store.reviewSessions.get(row.id) ?? row;
    const done = submission.state === 'posted';
    const updated = sessions.changed(
      current,
      done && current.state !== 'superseded' ? { state: 'submitted' } : {},
      done ? 'submitted' : 'updated',
    );
    const session = sessions.view(updated);
    if (session.projectId !== null) {
      try {
        deps.timeline.append(signOffEvent({ ...session, projectId: session.projectId }, submission));
      } catch (error) {
        // The Project may have gone meanwhile; the timeline never fails a sign-off.
        deps.logger.warn('Could not record a review sign-off on the timeline', {
          sessionId: row.id,
          code: toSuiteError(error).code,
        });
      }
    }
    return submission;
  }

  function postOnce(
    row: ReviewSessionRow,
    account: Account,
    stored: ReviewSubmissionRow,
    signal: AbortSignal,
  ): Promise<ReviewSubmission> {
    const id = stored.submission.id;
    const running = posting.get(id);
    if (running) return running;
    const started = postParts(row, account, stored, signal).finally(() => posting.delete(id));
    posting.set(id, started);
    return started;
  }

  return {
    async preview({ sessionId, verdict, summary }, signal) {
      const row = sessions.live(sessionId);
      const { account, api } = requireHost(deps, row.repository.host);
      refuseBlocked(sessions.view(row), verdict, api);
      const [composed, { canPush }] = await Promise.all([
        compose(row, account, verdict, summary, signal),
        api.repository(account.id, row.repository, signal),
      ]);
      const { session, posted, mode, hash } = composed;
      // Again as GitHub has the pull request now: a retarget blocks Approve (review Phase 2 plan §3.2).
      refuseBlocked(session, verdict, api);
      const now = deps.now().getTime();
      for (const [id, old] of previews) if (now - old.at > PREVIEW_TTL_MS) previews.delete(id);
      previews.set(sessionId, { hash, verdict, summary, at: now });

      const warnings: SubmitWarning[] = [];
      if (session.headSha !== session.testedSha) warnings.push('headMoved');
      if (canPush === false) warnings.push('noWriteAccess');
      if (session.mine) warnings.push('ownPullRequest');
      if (session.steps.some((step) => step.result === null)) warnings.push('stepsUnanswered');
      if (session.steps.some((step) => step.result === 'blocked')) warnings.push('blockedSteps');
      if (api.capabilities.checkRuns && account.auth === 'token') warnings.push('tokenNoChecks');
      // Review Phase 2 plan §3.1 and §3.2.
      if (session.currentBaseRef !== session.baseRef) warnings.push('baseChanged');
      if (session.steps.some(isCarried)) warnings.push('carriedSteps');
      return {
        previewHash: hash,
        testedSha: session.testedSha,
        headSha: session.headSha,
        review: posted.review,
        record: posted.record,
        comment: { mode, body: posted.comment.body },
        warnings,
        // Review Phase 3 plan §3.3.5: GitLab's external status check and unapprove, from WP 14.18.
        externalCheck: null,
        unapprove: false,
      };
    },

    async post(params, signal) {
      const row = sessions.live(params.sessionId);
      const { account, api } = requireHost(deps, row.repository.host);
      if (params.retry !== undefined) {
        const stored = store.reviewSubmissions.get(params.retry);
        if (!stored || stored.submission.sessionId !== row.id)
          throw suiteError('NOT_FOUND', `Submission ${params.retry} not found`);
        if (stored.submission.state === 'posted') return stored.submission;
        // Its text says who tested: another account would post it under the wrong name.
        if (!sameLogin(stored.login, account.login))
          throw suiteError(
            'INVALID_INPUT',
            `This sign-off was posted as @${stored.login}: sign in as them to retry it`,
          );
        // As GitHub has the pull request now: a retarget since the first try blocks an Approve (security review of #301).
        const fresh = await sessions.refreshHead(row, account, signal);
        refuseBlocked(sessions.view(fresh), stored.submission.verdict, api);
        return postOnce(fresh, account, stored, signal);
      }

      const preview = previews.get(row.id);
      if (!preview || preview.hash !== params.previewHash)
        throw suiteError('PREVIEW_REQUIRED', 'Preview the sign-off first', { data: { reason: 'missing' } });
      if (deps.now().getTime() - preview.at > PREVIEW_TTL_MS) {
        previews.delete(row.id);
        throw suiteError('PREVIEW_REQUIRED', 'The preview is too old: preview it again', {
          data: { reason: 'expired' },
        });
      }
      // Taken before anything is awaited, so a second press can't post it again; put back if nothing was posted.
      previews.delete(row.id);
      let stored: ReviewSubmissionRow;
      try {
        const { session, posted, hash } = await compose(
          row,
          account,
          preview.verdict,
          preview.summary,
          signal,
        );
        if (hash !== preview.hash)
          throw suiteError('PREVIEW_REQUIRED', 'The sign-off changed since its preview', {
            data: { reason: 'mismatch' },
          });
        // The text names the tested base, not the current one, so a retarget since the preview is checked here.
        refuseBlocked(session, preview.verdict, api);
        if (session.headSha !== session.testedSha && !params.acknowledge?.includes('headMoved'))
          throw suiteError('REVIEW_STALE', `New commits since ${shortSha(session.testedSha)}`, {
            data: { testedSha: session.testedSha, headSha: session.headSha },
          });
        stored = {
          submission: {
            id: deps.newId(),
            sessionId: row.id,
            verdict: preview.verdict,
            sha: session.testedSha,
            state: 'partial',
            review: null,
            record: null,
            comment: null,
            error: null,
            at: deps.now().toISOString(),
            external: null,
            unapproved: null,
          },
          posted,
          summary: preview.summary,
          login: account.login,
        };
        store.reviewSubmissions.insert(stored);
      } catch (error) {
        if (!previews.has(row.id)) previews.set(row.id, preview);
        throw error;
      }
      return postOnce(row, account, stored, signal);
    },
  };
}
