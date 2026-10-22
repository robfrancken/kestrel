import { pendingHandlers } from '#core/server/handlers';

// The project file's `sites` section (local sites design §4.3, §10.1–§10.2): WP 13.8 implements these.

export default pendingHandlers('13.8', ['sites.recipe.get', 'sites.recipe.suggest', 'sites.recipe.save']);
