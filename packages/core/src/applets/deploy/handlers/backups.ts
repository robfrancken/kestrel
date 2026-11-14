import { defineHandlers, pendingHandlers } from '#core/server/handlers';
import { deployService } from '../service';

// Backup timers (deploy Phase 4 plan §3.4): their change sets are deploy.changes.*'s `backup` area; this lists them,
// as root reads them on the Server. Copying a dump to this computer (2.67.0) arrives with WP 15.28.

export default {
  ...defineHandlers({
    'deploy.backups.list': ({ serverId }, { services, origin, signal }) =>
      deployService(services).backups.list(serverId, origin, signal),
  }),
  ...pendingHandlers('15.28', ['deploy.backups.download']),
};
