import { suiteError } from '@suite/contracts';

import { runtimeInternals } from '../runtime/internals';
import { defineHandlers } from '../server/handlers';

// query.* (spec 02 §5.10). A run starts at once and reports through events to the window that asked.
export default defineHandlers({
  'query.run': (params, { services, origin, signal }) => {
    // WP 4.1: this core can't bind parameters, so SQL that still holds placeholders never runs. WP 5.13 removes it.
    if (params.params !== undefined && Object.keys(params.params).length > 0)
      throw suiteError('UNSUPPORTED', 'Query parameters are not implemented yet (WP 5.13)', {
        data: { reason: 'params' },
      });
    return runtimeInternals(services).queries.run(params, origin, signal);
  },

  async 'query.cancel'({ runId }, { services, origin }) {
    await runtimeInternals(services).queries.cancel(runId, origin);
  },
});
