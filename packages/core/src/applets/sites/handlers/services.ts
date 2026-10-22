import { pendingHandlers } from '#core/server/handlers';

// A site's services through Docker Compose or Sail (local sites design §8): WP 13.10 implements these.

export default pendingHandlers('13.10', [
  'sites.services.list',
  'sites.services.start',
  'sites.services.stop',
  'sites.services.add',
  'sites.services.logs',
]);
