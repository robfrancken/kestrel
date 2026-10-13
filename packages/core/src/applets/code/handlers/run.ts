import { defineHandlers } from '../../../server/handlers';
import { codeService } from '../service';

// code.run and code.cancel (run-code design §3.1, §5). Everything about a run arrives as code.run.event and
// code.run.finished; a declined confirmation rejects PROMPT_CANCELLED and creates no run.

export default defineHandlers({
  'code.run': (params, { services, origin, signal }) =>
    codeService(services).runs.start(params, origin, signal),
  'code.cancel': ({ runId }, { services, origin }) => codeService(services).runs.cancel(runId, origin),
});
