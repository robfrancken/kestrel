import { defineHandlers } from '#core/server/handlers';
import { deployService } from '../service';

// Smoke checks (deploy Phase 4 plan §3.1.2, DEPLOY-38): the recipe's read-only checks against a deploy's current
// release, through `code`'s readOnly runner and the database's gate. A run's progress arrives as deploy.smoke.changed;
// nothing rolls back.

const smoke = (services: Parameters<typeof deployService>[0]) => deployService(services).smoke;

export default defineHandlers({
  'deploy.smoke.run': ({ deployId }, { services, origin }) => smoke(services).run(deployId, origin),
  'deploy.smoke.get': ({ smokeRunId }, { services }) => smoke(services).get(smokeRunId),
  'deploy.smoke.list': ({ projectId, environmentKey }, { services }) =>
    smoke(services).list(projectId, environmentKey),
});
