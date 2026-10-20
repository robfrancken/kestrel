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
    const block = verdictBlocks(s)[verdict];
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
