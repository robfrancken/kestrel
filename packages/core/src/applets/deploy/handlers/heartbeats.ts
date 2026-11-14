import { defineHandlers } from '#core/server/handlers';
import { deployService } from '../service';

// Heartbeats (deploy Phase 4 plan §3.5): the URL is set write-only here, and the timers are deploy.changes.*'s
// `heartbeat` area. Neither method answers a URL.

export default defineHandlers({
  'deploy.heartbeats.list': ({ serverId }, { services, origin, signal }) =>
    deployService(services).heartbeats.list(serverId, origin, signal),
  'deploy.heartbeats.setUrl': ({ serverId, slug, secret }, { services }) =>
    deployService(services).heartbeats.setUrl({ serverId, slug, secret }),
});
