import { pendingHandlers } from '#core/server/handlers';

// The recipe in the project file's `deploy` key (deploy applet design §3.2), and main's approval of the commands it
// runs (review of #147): frozen by WP 15.1, built in WP 15.3.
export default pendingHandlers('15.3', [
  'deploy.recipe.get',
  'deploy.recipe.suggest',
  'deploy.recipe.save',
  'deploy.recipe.approve',
]);
