import { defineHandlers, pendingHandlers } from '#core/server/handlers';
import { deployService } from '../service';

// The Server page's probe and managed state (deploy Phase 2 plan §3.2, §3.3). The probe is read-only and needs no
// sudo; the state lands in WP 15.11b (Phase 2 PR 9) and until then rejects UNSUPPORTED.

export default defineHandlers({
  'deploy.servers.probe': ({ serverId }, { services, origin, signal }) =>
    deployService(services).servers.probe(serverId, origin, signal),
  ...pendingHandlers('15.11b', ['deploy.servers.state']),
});
