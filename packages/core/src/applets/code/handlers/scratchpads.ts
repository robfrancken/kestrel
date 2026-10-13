import { defineHandlers } from '../../../server/handlers';
import { codeService } from '../service';

// code.scratchpads.* (run-code design §4, §5, §10).

export default defineHandlers({
  'code.scratchpads.list': ({ projectId }, { services }) => codeService(services).scratchpads.list(projectId),
  'code.scratchpads.get': ({ id }, { services }) => codeService(services).scratchpads.get(id),
  'code.scratchpads.create': ({ draft }, { services }) => codeService(services).scratchpads.create(draft),
  'code.scratchpads.update': ({ id, patch }, { services }) =>
    codeService(services).scratchpads.update(id, patch),
  'code.scratchpads.remove': ({ id }, { services }) => codeService(services).scratchpads.remove(id),
  'code.scratchpads.saveToRepository': ({ id, overwrite }, { services }) =>
    codeService(services).scratchpads.saveToRepository(id, overwrite),
  'code.scratchpads.writeShared': ({ projectId, fileName, code }, { services }) =>
    codeService(services).scratchpads.writeShared(projectId, fileName, code),
});
