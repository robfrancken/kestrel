import { asMockEngine } from '../fixtures/engines';
import { defineMockHandlers } from '../runtime/define';
import { effectiveLevel, summarize } from '../runtime/safety';

export default defineMockHandlers({
  'safety.classify': ({ connectionId, sql }, { mock }) => ({
    statements: summarize(sql, asMockEngine(mock.connection(connectionId).engine)),
  }),
  'safety.level': ({ connectionId }, { mock }) => effectiveLevel(mock, connectionId),
});
