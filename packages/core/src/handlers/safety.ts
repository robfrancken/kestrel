import { suiteError } from '@suite/contracts';

import { runtimeInternals } from '../runtime/internals';
import { summarize } from '../runtime/safety';
import { defineHandlers } from '../server/handlers';

// safety.* (spec 02 §5.15). Classification splits with the connection's driver dialect: the open connection's, which
// knows the server version, or else the driver's dialect for an unknown server.
export default defineHandlers({
  'safety.classify'({ connectionId, sql }, { services }) {
    const config = services.store.connections.get(connectionId);
    if (!config) throw suiteError('NOT_FOUND', `Connection ${connectionId} not found`);
    const dialect = services.connections.info(connectionId)
      ? services.connections.dialect(connectionId)
      : services.drivers.get(config.engine).createDialect(null);
    return { statements: summarize(sql, dialect.sqlToolsDialect) };
  },

  'safety.level': ({ connectionId }, { services }) => services.safety.effectiveLevel(connectionId),

  // Suite principles §4 (coordinator decision 2026-10-14): an environment's effective rungs, their sources and flags.
  'safety.effectivePolicy': (params, { services }) => runtimeInternals(services).protection.effective(params),
});
