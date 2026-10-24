import { defineMockHandlers } from '#mock-core/runtime/define';
import { endShare } from '../phase3-state';
import { setToken, shareLink, shareTools, startShare } from '../shares';
import { siteRecord } from '../store';

// Sharing (local sites Phase 3 plan §3.4): one running site, with an expiry, never by default.

export default defineMockHandlers({
  'sites.shares.tools': (_params, { mock }) => shareTools(mock),
  'sites.shares.start': (params, { mock, origin, signal }) => startShare(mock, params, origin, signal),
  'sites.shares.link': ({ siteId }, { mock }) => shareLink(mock, siteId),
  'sites.shares.stop': ({ siteId }, { mock }) => {
    endShare(mock, siteRecord(mock, siteId).id);
    return null;
  },
  'sites.shares.setToken': ({ kind, token }, { mock }) => {
    setToken(mock, kind, token);
    return null;
  },
});
