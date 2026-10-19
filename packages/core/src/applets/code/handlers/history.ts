import { defineHandlers } from '#core/server/handlers';
import { exportMarkdown } from '../export';
import { codeService } from '../service';

// code.history.* and code.exportMarkdown (query-lens design §6.1, §6.3).

export default defineHandlers({
  'code.history.list': ({ scratchpad, before, limit }, { services }) =>
    codeService(services).history.list(scratchpad, before, limit),
  'code.history.get': ({ runId }, { services }) => codeService(services).history.get(runId),
  'code.history.remove': ({ runId }, { services }) => codeService(services).history.remove(runId),
  'code.history.clear': ({ scratchpad }, { services }) => codeService(services).history.clear(scratchpad),
  'code.exportMarkdown': ({ path, markdown }) => exportMarkdown(path, markdown),
});
