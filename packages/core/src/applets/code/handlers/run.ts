import { defineHandlers, pendingHandlers } from '#core/server/handlers';
import { codeService } from '../service';

// code.run and code.cancel (run-code design §3.1, §5). Everything about a run arrives as code.run.event and
// code.run.finished; a declined confirmation rejects PROMPT_CANCELLED and creates no run.

export default defineHandlers({
  'code.run': (params, { services, origin, signal }) =>
    codeService(services).runs.start(params, origin, signal),
  'code.cancel': ({ runId }, { services, origin }) => codeService(services).runs.cancel(runId, origin),
  // code.apply (query-lens design §5.5). Owner: C6a (WP 8.6a); rejects with UNSUPPORTED until then.
  ...pendingHandlers('8.6a', ['code.apply']),
});
