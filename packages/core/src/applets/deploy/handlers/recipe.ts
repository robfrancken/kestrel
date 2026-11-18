import { defineHandlers } from '#core/server/handlers';
import { deployService } from '../service';

// The recipe in the project file's `deploy` key (deploy applet design §3.2), and main's approval of the commands it
// runs (review of #147): nothing in a recipe runs on a Server before deploy.recipe.approve.

export default defineHandlers({
  'deploy.recipe.get': ({ projectId }, { services }) => deployService(services).recipe.get(projectId),
  'deploy.recipe.suggest': ({ projectId }, { services }) => deployService(services).recipe.suggest(projectId),
  'deploy.recipe.save': ({ projectId, section }, { services }) =>
    deployService(services).recipe.save(projectId, section),
  'deploy.recipe.approve': (params, { services, origin, signal }) =>
    deployService(services).recipe.approve(params, origin, signal),
});
