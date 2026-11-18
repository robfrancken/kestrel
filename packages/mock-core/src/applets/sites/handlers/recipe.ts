import { defineMockHandlers } from '#mock-core/runtime/define';
import { recipeState, saveRecipe, suggestRecipe } from '../recipe';

// The project file's `sites` section (local sites design §4.3, §10.1–§10.2): read, suggested and saved.

export default defineMockHandlers({
  'sites.recipe.get': ({ siteId }, { mock }) => recipeState(mock, siteId),
  'sites.recipe.suggest': ({ siteId }, { mock }) => suggestRecipe(mock, siteId),
  'sites.recipe.save': ({ siteId, section }, { mock }) => saveRecipe(mock, siteId, section),
});
