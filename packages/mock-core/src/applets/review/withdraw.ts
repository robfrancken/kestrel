import {
  repoSlug,
  suiteError,
  type Account,
  type WithdrawPreview,
  type WithdrawRecord,
} from '@suite/contracts';

import { sha256Hex } from '#mock-core/runtime/hash';
import type { MockState } from '#mock-core/runtime/state';
import { nextPostedId, recordPosted, repo, shortSha } from './github';
import { liveSession, mockReview } from './sessions';

// Withdrawing the QA check in the mock (review Phase 2 plan §3.2): after a retarget, one previewed failure record on
// the head the tester's Approve was posted on. No review, no comment, no timeline entry.

function withdrawal(
  mock: MockState,
  sessionId: string,
  account: Account,
): Omit<WithdrawPreview, 'previewHash'> {
  const s = liveSession(mock, sessionId);
  const approved = s.submissions
    .filter((sub) => sub.state === 'posted' && sub.verdict === 'approve' && sub.record !== null)
    .at(-1);
  if (s.currentBaseRef === s.baseRef || !approved || approved.sha !== s.headSha)
    throw suiteError('INVALID_INPUT', 'There is no QA check of yours to withdraw on this pull request', {
      data: { reason: 'nothingToWithdraw' },
    });
  const title = 'Base changed: test again';
  const check = s.checklist.check;
  // Review Phase 3 plan §3.3.5: on GitLab, the external check's failed and the tester's approval withdrawn too.
  const gitlab = account.kind === 'gitlab';
  const external = gitlab && (repo(mock, s.repository).externalChecks?.includes(check) ?? false);
  return {
    externalCheck: external ? { name: check, status: 'failed' } : null,
    unapprove: gitlab,
    sha: approved.sha,
    record:
      account.auth === 'token'
        ? { kind: 'status', context: check, state: 'failure', description: title }
        : {
            kind: 'checkRun',
            name: check,
            conclusion: 'failure',
            title,
            summary: `This was signed off for ${s.baseRef} at ${shortSha(approved.sha)}. The pull request now targets ${s.currentBaseRef}, so test it again.`,
          },
  };
}

export async function previewWithdrawal(
  mock: MockState,
  sessionId: string,
  account: Account,
): Promise<WithdrawPreview> {
  const found = withdrawal(mock, sessionId, account);
  const previewHash = await sha256Hex(JSON.stringify(found));
  mockReview(mock).withdrawals.set(sessionId, previewHash);
  return { previewHash, ...found };
}

export async function postWithdrawal(
  mock: MockState,
  sessionId: string,
  previewHash: string,
  account: Account,
): Promise<WithdrawRecord> {
  const found = withdrawal(mock, sessionId, account);
  const previewed = mockReview(mock).withdrawals.get(sessionId);
  if (previewed !== previewHash)
    throw suiteError('PREVIEW_REQUIRED', 'Preview the withdrawal first', { data: { reason: 'missing' } });
  if ((await sha256Hex(JSON.stringify(found))) !== previewHash)
    throw suiteError('PREVIEW_REQUIRED', 'The withdrawal changed since its preview', {
      data: { reason: 'mismatch' },
    });
  mockReview(mock).withdrawals.delete(sessionId);
  const s = liveSession(mock, sessionId);
  const { record } = found;
  recordPosted(mock, s.repository, {
    record: {
      sha: found.sha,
      kind: record.kind,
      name: record.kind === 'checkRun' ? record.name : record.context,
      conclusion: 'failure',
      base: s.baseRef,
      thisApp: true,
    },
  });
  const id = nextPostedId(mock);
  return {
    record:
      record.kind === 'checkRun'
        ? { kind: 'checkRun', id, url: `https://${s.repository.host}/${repoSlug(s.repository)}/runs/${id}` }
        : { kind: 'status', id, url: null },
    external: found.externalCheck === null ? null : { id: nextPostedId(mock), url: null },
    unapproved: found.unapprove ? true : null,
  };
}
