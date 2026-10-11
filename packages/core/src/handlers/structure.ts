import { runtimeInternals } from '../runtime/internals';
import { defineHandlers } from '../server/handlers';

// structure.* (spec 02 §5.14): preview the DDL, then apply exactly what was previewed.
export default defineHandlers({
  'structure.preview': ({ connectionId, database, op }, { services }) =>
    runtimeInternals(services).structure.preview(connectionId, database, op),

  'structure.apply': ({ connectionId, database, op, confirmationToken }, { services }) =>
    runtimeInternals(services).structure.apply(connectionId, database, op, confirmationToken),
});
