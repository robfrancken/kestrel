import { defineHandlers } from '#core/server/handlers';
import { codeService } from '../service';

// code.run, code.apply and code.cancel (run-code design §3.1, §5; query-lens design §5.5). Everything about a run
// arrives as code.run.event and code.run.finished; a declined approval rejects PROMPT_CANCELLED and creates no run.

export default defineHandlers({
  'code.run': (params, { services, origin, signal }) =>
    codeService(services).runs.start(params, origin, signal),
  'code.apply': ({ runId }, { services, origin, signal }) =>
    codeService(services).runs.apply(runId, origin, signal),
  'code.cancel': ({ runId }, { services, origin }) => codeService(services).runs.cancel(runId, origin),
});
