import { pathGrantsOf } from '#core/files';
import { defineHandlers } from '#core/server/handlers';
import { deployService } from '../service';

// Backup timers (deploy Phase 4 plan §3.4): their change sets are deploy.changes.*'s `backup` area; this lists them,
// as root reads them on the Server. A download (WP 15.28) writes only the path the user chose in the save dialog,
// checked before anything touches the disk or the Server, and gets its real path.

export default defineHandlers({
  'deploy.backups.list': ({ serverId }, { services, origin, signal }) =>
    deployService(services).backups.list(serverId, origin, signal),
  'deploy.backups.download': async (
    { serverId, slug, dump, beforeRestore, path },
    { services, origin, signal },
  ) =>
    deployService(services).backups.download(
      serverId,
      { slug, name: dump, beforeRestore, file: await pathGrantsOf(services).require(path, 'write') },
      origin,
      signal,
    ),
});
