import { requireAccount } from '#mock-core/runtime/accounts';
import { defineMockHandlers } from '#mock-core/runtime/define';
import { liveSession } from '../sessions';
import { postWithdrawal, previewWithdrawal } from '../withdraw';

// Withdrawing the QA check after a retarget (review Phase 2 plan §3.2): preview, then post exactly that.

export default defineMockHandlers({
  'review.withdraw.preview': ({ sessionId }, { mock }) =>
    previewWithdrawal(mock, sessionId, requireAccount(mock, liveSession(mock, sessionId).repository.host)),
  'review.withdraw.post': ({ sessionId, previewHash }, { mock }) =>
    postWithdrawal(
      mock,
      sessionId,
      previewHash,
      requireAccount(mock, liveSession(mock, sessionId).repository.host),
    ),
});
