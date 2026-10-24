import { pendingHandlers } from '#core/server/handlers';

// Managed runtimes (local sites Phase 3 plan §3.1, SITES-15): the pinned manifest's PHP, Node and service builds,
// installed on request. WP 13.15 implements them.

export default pendingHandlers('13.15', [
  'sites.managed.list',
  'sites.managed.install',
  'sites.managed.cancel',
  'sites.managed.remove',
]);
