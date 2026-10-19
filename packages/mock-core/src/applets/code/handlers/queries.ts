import { defineMockHandlers } from '#mock-core/runtime/define';
import { inlineBindings } from '../inline';

// code.queries.inline (query-lens design §4.3): the connection must be open (NOT_FOUND, reason notOpen, otherwise),
// for its engine's literals.

export default defineMockHandlers({
  'code.queries.inline': ({ connectionId, sql, bindings, position }, { mock }) =>
    inlineBindings({ sql, bindings, engine: mock.ready(connectionId).server.engine, position }),
});
