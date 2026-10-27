import { defineHandlers, pendingHandlers } from '#core/server/handlers';

// Smoke checks (deploy Phase 4 plan §3.1): the recipe's read-only checks after a deploy, through `code`'s readOnly runner
// and the database's gate. They land in WP 15.22 (Phase 4 PR 2); until then every method rejects UNSUPPORTED.

export default defineHandlers({
  ...pendingHandlers('15.22', ['deploy.smoke.run', 'deploy.smoke.get', 'deploy.smoke.list']),
});
