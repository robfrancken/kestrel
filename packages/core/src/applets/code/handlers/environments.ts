import { defineHandlers } from '../../../server/handlers';
import { codeService } from '../service';

// code.environments.* (run-code design §10): the targets the target chip shows, and edits to them.

export default defineHandlers({
  'code.environments.list': ({ projectId }, { services }) =>
    codeService(services).environments.list(projectId),
  'code.environments.save': ({ projectId, environmentKey, settings }, { services }) =>
    codeService(services).environments.save(projectId, environmentKey, settings),
});
