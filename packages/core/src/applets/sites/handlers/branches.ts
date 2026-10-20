import { pendingHandlers } from '#core/server/handlers';

// Run branch (local sites design §9): frozen by WP 13.1 as the seam `review` builds against, built in WP 13.7.
export default pendingHandlers('13.7', [
  'sites.branches.plan',
  'sites.branches.apply',
  'sites.branches.cancel',
  'sites.branches.get',
]);
