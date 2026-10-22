import { defineHandlers, pendingHandlers } from '#core/server/handlers';
import { sitesService } from '../service';

// The project file's `sites` section (local sites design §4.3, §10.1): read it with what the next start must ask, and
// save it into the main site's Project file. Recipe import (sites.recipe.suggest) is WP 13.8's second part.

export default defineHandlers({
  ...pendingHandlers('13.8', ['sites.recipe.suggest']),
  'sites.recipe.get': ({ siteId }, { services }) => sitesService(services).recipe(siteId),
  'sites.recipe.save': ({ siteId, section }, { services }) =>
    sitesService(services).saveRecipe(siteId, section),
});
