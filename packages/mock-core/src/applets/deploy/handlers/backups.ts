import { defineMockHandlers } from '#mock-core/runtime/define';
import { listBackups } from '../areas-timers';
import { serverRecord } from '../machine';

// Backup timers (deploy Phase 4 plan §3.4): their change sets are deploy.changes.*'s `backup` area.

export default defineMockHandlers({
  'deploy.backups.list': ({ serverId }, { mock }) => (
    serverRecord(mock, serverId),
    listBackups(mock, serverId)
  ),
});
