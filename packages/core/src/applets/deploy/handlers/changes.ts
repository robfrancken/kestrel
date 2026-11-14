import { defineHandlers } from '#core/server/handlers';
import { deployService } from '../service';

// Change sets (deploy Phase 2 plan §3.1): planned from what the Server has, approved by their hash at their class's
// rung, and applied by a job on the Server (deploy.jobs.*). Each area's module lands with its own PR; until then a
// change set for it rejects UNSUPPORTED.

const changes = (services: Parameters<typeof deployService>[0]) => deployService(services).changes;

export default defineHandlers({
  'deploy.changes.plan': ({ serverId, request }, { services, origin, signal }) =>
    changes(services).plan(serverId, request, origin, signal),
  'deploy.changes.apply': ({ changeSetId, hash }, { services, origin, signal }) =>
    changes(services).apply(changeSetId, hash, origin, signal),
  'deploy.changes.discard': ({ changeSetId }, { services }) => changes(services).discard(changeSetId),
});
