import { defineHandlers, pendingHandlers } from '#core/server/handlers';

// Provisioning (deploy Phase 3 plan §3.1–§3.3): the check, the plan, one approval and the run. The provisioner lands
// in WP 15.18c (Phase 3 PR 4); until then every method rejects UNSUPPORTED.

export default defineHandlers({
  ...pendingHandlers('15.18c', [
    'deploy.provision.check',
    'deploy.provision.plan',
    'deploy.provision.apply',
    'deploy.provision.discard',
    'deploy.provision.get',
    'deploy.provision.list',
    'deploy.provision.cancel',
    'deploy.provision.resume',
  ]),
});
