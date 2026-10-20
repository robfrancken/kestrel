import { defineMockHandlers } from '#mock-core/runtime/define';
import { recipeState, saveRecipe, suggestRecipe } from '../recipe';
import { approveRecipe } from '../target';

// deploy.recipe.* (deploy applet design §3.2, §3.8): the `deploy` key of the Project's fake project file, and main's
// approval of what it runs (review of #147).

export default defineMockHandlers({
  'deploy.recipe.get': ({ projectId }, { mock }) => recipeState(mock, projectId),
  'deploy.recipe.suggest': ({ projectId }, { mock }) => suggestRecipe(mock, projectId),
  'deploy.recipe.save': ({ projectId, section }, { mock }) => saveRecipe(mock, projectId, section),
  'deploy.recipe.approve': ({ projectId, environmentKey }, { mock }) =>
    approveRecipe(mock, projectId, environmentKey),
});
