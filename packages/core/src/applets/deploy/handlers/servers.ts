import { defineHandlers } from '#core/server/handlers';
import { deployService } from '../service';

// The Server page's probe and managed state (deploy Phase 2 plan §3.2, §3.3): both read-only. The probe needs no
// sudo; the state reads as root when the SSH user may, and names each managed file's drift.

export default defineHandlers({
  'deploy.servers.probe': ({ serverId }, { services, origin, signal }) =>
    deployService(services).servers.probe(serverId, origin, signal),
  'deploy.servers.state': ({ serverId }, { services, origin, signal }) =>
    deployService(services).servers.state(serverId, origin, signal),
});
