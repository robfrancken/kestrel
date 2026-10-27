import { defineMockHandlers } from '#mock-core/runtime/define';
import { followLog, logSources, readLog, unfollowLog } from '../logs';

// Logs (deploy Phase 4 plan §3.2): canned, already masked lines; a follow sends its window a line, until unfollow or
// the window closes.

export default defineMockHandlers({
  'deploy.logs.sources': (params, { mock }) => logSources(mock, params),
  'deploy.logs.read': (params, { mock }) => readLog(mock, params),
  'deploy.logs.follow': (params, { mock, origin }) => followLog(mock, params, origin),
  'deploy.logs.unfollow': ({ followId }, { mock }) => unfollowLog(mock, followId),
});
