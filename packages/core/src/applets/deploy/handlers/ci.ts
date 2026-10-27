import { defineHandlers, pendingHandlers } from '#core/server/handlers';

// Push-to-deploy (deploy Phase 4 plan §3.6): a forced-command key and the deploy script on the Server, and a workflow
// file on the user's press. It lands in WP 15.26 (Phase 4 PR 10); until then every method rejects UNSUPPORTED.

export default defineHandlers({
  ...pendingHandlers('15.26', [
    'deploy.ci.status',
    'deploy.ci.plan',
    'deploy.ci.apply',
    'deploy.ci.discard',
    'deploy.ci.writeWorkflow',
  ]),
});
