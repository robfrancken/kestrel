import { pendingHandlers } from '#core/server/handlers';

// sites.* records, detection, runtimes and checks (local sites design §4.2): frozen by WP 13.1, built in WP 13.3.
export default pendingHandlers('13.3', [
  'sites.list',
  'sites.get',
  'sites.detect',
  'sites.create',
  'sites.update',
  'sites.remove',
  'sites.runtimes',
  'sites.checks',
]);
