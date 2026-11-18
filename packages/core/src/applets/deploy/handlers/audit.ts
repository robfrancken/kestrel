import { defineHandlers } from '#core/server/handlers';
import { deployService } from '../service';

// The read-only audit (deploy Phase 4 plan §3.3; DEPLOY-40): run reads the Server on the user's press and keeps the
// result as its last audit; last reads that. Neither changes anything on the Server.

export default defineHandlers({
  'deploy.audit.run': ({ serverId }, { services, origin, signal }) =>
    deployService(services).audit.run(serverId, origin, signal),
  'deploy.audit.last': ({ serverId }, { services }) => deployService(services).audit.last(serverId),
});
