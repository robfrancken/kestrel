import { defineHandlers } from '#core/server/handlers';
import { deployService } from '../service';

// The write-only .env key editor and the keys changed since the last good deploy (deploy Phase 2 plan §3.6): names
// only, and values travel only to the Server's stdin. A write walks the `write` rung.

export default defineHandlers({
  'deploy.env.keys': (params, { services, origin, signal }) => deployService(services).env.keys(params, origin, signal),
  'deploy.env.set': (params, { services, origin, signal }) => deployService(services).env.set(params, origin, signal),
  'deploy.env.changedSince': (params, { services, origin, signal }) =>
    deployService(services).env.changedSince(params, origin, signal),
});
