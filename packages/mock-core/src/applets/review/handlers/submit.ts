import { suiteError, verdictBlocks } from '@suite/contracts';

import { requireAccount } from '#mock-core/runtime/accounts';
import { defineMockHandlers } from '#mock-core/runtime/define';
import { postSignOff, previewSignOff } from '../posts';
import { liveSession } from '../sessions';

// Signing off (review design §3.5) in the mock: preview, then post exactly what was previewed.

export default defineMockHandlers({
  'review.submit.preview': async ({ sessionId, verdict, summary }, { mock }) => {
    const s = liveSession(mock, sessionId);
    const account = requireAccount(mock, s.repository.host);
    // Review Phase 3 plan §3.2.1: an exploratory session posts a wrap-up, never a sign-off.
    if (s.explore !== null)
      throw suiteError('INVALID_INPUT', 'An exploratory session is wrapped up, not signed off', {
        data: { reason: 'exploratory' },
      });
    // Phase 3 plan §3.3.4: GitLab binds an approval to the head it was given on.
    const block = verdictBlocks(s, { approvalPinnedToHead: account.kind === 'gitlab' })[verdict];
    if (block !== null)
      throw suiteError('INVALID_INPUT', `This session can't be signed off with ${verdict}`, {
        data: { reason: block },
      });
    return previewSignOff(mock, s, account, verdict, summary);
  },

  'review.submit.post': async (params, { mock }) => {
    const s = liveSession(mock, params.sessionId);
    return postSignOff(mock, s, requireAccount(mock, s.repository.host), params);
  },
});
