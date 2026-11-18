import { defineMockHandlers } from '#mock-core/runtime/define';
import { dumpOf, listBackups, timersOf } from '../areas-timers';
import { serverRecord } from '../machine';
import { refusal } from '../refusals';

// Backup timers (deploy Phase 4 plan §3.4): their change sets are deploy.changes.*'s `backup` area. A download (2.67.0)
// answers the dump's size; the mock writes no file, as it runs in the browser too. A backup it doesn't have has no
// dump either: as the core, which reads the dump by its path, it is `backupDumpMissing`.

export default defineMockHandlers({
  'deploy.backups.list': ({ serverId }, { mock }) => (
    serverRecord(mock, serverId),
    listBackups(mock, serverId)
  ),
  'deploy.backups.download': ({ serverId, slug, dump, beforeRestore }, { mock }) => {
    const server = serverRecord(mock, serverId);
    const backup = timersOf(mock, serverId).backups.get(slug);
    if (!backup) throw refusal('NOT_FOUND', 'backupDumpMissing', `${dump} isn’t on ${server.name}`);
    return { bytes: dumpOf(backup, dump, beforeRestore, server).bytes };
  },
});
