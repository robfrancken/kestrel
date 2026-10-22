import { runtimeInternals } from '../runtime/internals';
import { defineHandlers } from '../server/handlers';

// query.* (spec 02 §5.10). A run starts at once and reports through events to the window that asked. Its params
// (WP 5.13) are bound through the driver: runtime/query/params.ts.
export default defineHandlers({
  'query.run': (params, { services, origin, signal }) =>
    runtimeInternals(services).queries.run(params, origin, signal),

  async 'query.cancel'({ runId }, { services, origin }) {
    await runtimeInternals(services).queries.cancel(runId, origin);
  },
});
