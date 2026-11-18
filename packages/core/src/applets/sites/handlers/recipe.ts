import { defineHandlers } from '#core/server/handlers';
import { sitesService } from '../service';

// The project file's `sites` section (local sites design §4.3, §10.1, §10.2): read it with what the next start must
// ask, suggest one from the tools the folder already uses, and save it into the main site's Project file.

export default defineHandlers({
  'sites.recipe.get': ({ siteId }, { services }) => sitesService(services).recipe(siteId),
  'sites.recipe.suggest': ({ siteId }, { services }) => sitesService(services).suggestRecipe(siteId),
  'sites.recipe.save': ({ siteId, section }, { services }) =>
    sitesService(services).saveRecipe(siteId, section),
});
