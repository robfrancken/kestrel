import { defineMockHandlers } from '#mock-core/runtime/define';
import { listHeartbeats, setHeartbeatUrl } from '../areas-timers';
import { serverRecord } from '../machine';

// Heartbeats (deploy Phase 4 plan §3.5): the URL is set write-only, and the timers are deploy.changes.*'s `heartbeat`
// area.

export default defineMockHandlers({
  'deploy.heartbeats.list': ({ serverId }, { mock }) => (
    serverRecord(mock, serverId),
    listHeartbeats(mock, serverId)
  ),
  'deploy.heartbeats.setUrl': ({ serverId, slug, secret }, { mock }) => {
    serverRecord(mock, serverId);
    setHeartbeatUrl(mock, serverId, slug, secret);
  },
});
