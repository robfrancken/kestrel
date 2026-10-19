import { defineHandlers } from '#core/server/handlers';
import { inlineBindings } from '../inline';

// code.queries.inline (query-lens design §4.3). The connection must be open: its dialect escapes for the session, and
// one that isn't open rejects NOT_FOUND with reason 'notOpen'. A failed check logs only its reason.

export default defineHandlers({
  'code.queries.inline': ({ connectionId, sql, bindings, position }, { services }) => {
    const result = inlineBindings({
      sql,
      bindings,
      dialect: services.connections.dialect(connectionId),
      ...(position === undefined ? {} : { position }),
    });
    if (!result.inlined && result.reason === 'verifyFailed')
      services.logger.warn('A captured query failed the inlining check', { reason: result.reason });
    return result;
  },
});
