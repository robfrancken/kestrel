import { runtimeInternals } from '../runtime/internals';
import { defineHandlers } from '../server/handlers';
import { recordStructureChange } from '../timeline/structure';

// structure.* (spec 02 §5.14): preview the DDL, then apply exactly what was previewed. Applied changes on protected
// Project environments go to the timeline (suite principles §6).
export default defineHandlers({
  'structure.preview': ({ connectionId, database, op }, { services }) =>
    runtimeInternals(services).structure.preview(connectionId, database, op),

  'structure.apply': async ({ connectionId, database, op, confirmationToken }, { services }) => {
    const result = await runtimeInternals(services).structure.apply(
      connectionId,
      database,
      op,
      confirmationToken,
    );
    if (result.status === 'applied')
      await recordStructureChange(services, { connectionId, op, executed: result.executed });
    return result;
  },
});
