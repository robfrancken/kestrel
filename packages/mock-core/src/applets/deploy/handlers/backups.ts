import { suiteError } from '@suite/contracts';

import { defineMockHandlers } from '#mock-core/runtime/define';
import { dumpOf, listBackups, timersOf } from '../areas-timers';
import { serverRecord } from '../machine';

// Backup timers (deploy Phase 4 plan §3.4): their change sets are deploy.changes.*'s `backup` area. A download (2.65.0)
// answers the dump's size; the mock writes no file, as it runs in the browser too.

export default defineMockHandlers({
  'deploy.backups.list': ({ serverId }, { mock }) => (
    serverRecord(mock, serverId),
    listBackups(mock, serverId)
  ),
  'deploy.backups.download': ({ serverId, slug, dump, beforeRestore }, { mock }) => {
    const server = serverRecord(mock, serverId);
    const backup = timersOf(mock, serverId).backups.get(slug);
    if (!backup) throw suiteError('NOT_FOUND', `No backup ${slug} on this server`);
    return { bytes: dumpOf(backup, dump, beforeRestore, server).bytes };
  },
});
