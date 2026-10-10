import { runtimeInternals } from '../runtime/internals';
import { defineHandlers } from '../server/handlers';

// table.* (spec 02 §5.12): pages, counts, SQL and key resolution on the browse session.
export default defineHandlers({
  'table.page': (params, { services, origin, signal }) =>
    runtimeInternals(services).table.page(params, origin, signal),

  'table.count': (params, { services, signal }) => runtimeInternals(services).table.count(params, signal),

  'table.sql': async (params, { services }) => ({ sql: await runtimeInternals(services).table.sql(params) }),

  'table.key': ({ ref }, { services }) => runtimeInternals(services).table.key(ref),
});
