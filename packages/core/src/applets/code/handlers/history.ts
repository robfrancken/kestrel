import { pathGrantsOf } from '#core/files';
import { defineHandlers } from '#core/server/handlers';
import { exportMarkdown } from '../export';
import { codeService } from '../service';

// code.history.* and code.exportMarkdown (query-lens design §6.1, §6.3). The export writes only the path the user
// chose in the save dialog, checked before anything touches the disk (review of #102), and gets its real path.

export default defineHandlers({
  'code.history.list': ({ scratchpad, before, limit }, { services }) =>
    codeService(services).history.list(scratchpad, before, limit),
  'code.history.get': ({ runId }, { services }) => codeService(services).history.get(runId),
  'code.history.remove': ({ runId }, { services }) => codeService(services).history.remove(runId),
  'code.history.clear': ({ scratchpad }, { services }) => codeService(services).history.clear(scratchpad),
  'code.exportMarkdown': async ({ path, markdown }, { services }) =>
    exportMarkdown(await pathGrantsOf(services).require(path, 'write'), markdown),
});
