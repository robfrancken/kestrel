import { defineMockHandlers } from '#mock-core/runtime/define';
import { getSmoke, listSmoke, runSmoke } from '../smoke';

// Smoke checks (deploy Phase 4 plan §3.1): the recipe's checks against canned answers, for the live deploy only;
// deploy.smoke.changed goes to every window.

export default defineMockHandlers({
  'deploy.smoke.run': ({ deployId }, { mock }) => runSmoke(mock, deployId),
  'deploy.smoke.get': ({ smokeRunId }, { mock }) => getSmoke(mock, smokeRunId),
  'deploy.smoke.list': ({ projectId, environmentKey }, { mock }) =>
    listSmoke(mock, projectId, environmentKey),
});
