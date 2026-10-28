import { defineHandlers } from '#core/server/handlers';
import { deployService } from '../service';

// Backup timers (deploy Phase 4 plan §3.4): their change sets are deploy.changes.*'s `backup` area; this lists them,
// as root reads them on the Server.

export default defineHandlers({
  'deploy.backups.list': ({ serverId }, { services, origin, signal }) =>
    deployService(services).backups.list(serverId, origin, signal),
});
