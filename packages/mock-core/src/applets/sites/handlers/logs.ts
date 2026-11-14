import { defineMockHandlers } from '#mock-core/runtime/define';
import { clearLog, followLog, readLog, unfollowLog } from '../logs';

// Process logs (local sites design §5.2): sites.log goes only to the windows that follow a process.

export default defineMockHandlers({
  'sites.logs.read': ({ siteId, process, before, limit }, { mock }) =>
    readLog(mock, siteId, process, before, limit),
  'sites.logs.follow': ({ siteId, process }, { mock, origin }) => followLog(mock, siteId, process, origin),
  'sites.logs.unfollow': ({ siteId, process }, { mock, origin }) =>
    unfollowLog(mock, siteId, process, origin),
  'sites.logs.clear': ({ siteId, process }, { mock }) => clearLog(mock, siteId, process),
});
