import { asMockEngine } from '../fixtures/engines';
import { defineMockHandlers } from '../runtime/define';
import { effective } from '../runtime/protection';
import { effectiveLevel, summarize } from '../runtime/safety';

export default defineMockHandlers({
  'safety.classify': ({ connectionId, sql }, { mock }) => ({
    statements: summarize(sql, asMockEngine(mock.connection(connectionId).engine)),
  }),
  'safety.level': ({ connectionId }, { mock }) => effectiveLevel(mock, connectionId),
  // Suite principles §4 (coordinator decision 2026-10-14): an environment's effective rungs, their sources and flags.
  'safety.effectivePolicy': (params, { mock }) => effective(mock, params).policy,
});
