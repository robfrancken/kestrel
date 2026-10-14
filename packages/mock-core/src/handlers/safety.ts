import { suiteError } from '@suite/contracts';

import { asMockEngine } from '../fixtures/engines';
import { defineMockHandlers } from '../runtime/define';
import { effectiveLevel, summarize } from '../runtime/safety';

export default defineMockHandlers({
  'safety.classify': ({ connectionId, sql }, { mock }) => ({
    statements: summarize(sql, asMockEngine(mock.connection(connectionId).engine)),
  }),
  'safety.level': ({ connectionId }, { mock }) => effectiveLevel(mock, connectionId),
  // Suite principles §4 (coordinator decision 2026-10-14). Owner: F3 (WP 11.3); rejects with UNSUPPORTED until then.
  'safety.effectivePolicy': () => {
    throw suiteError('UNSUPPORTED', 'The mock core gets safety.effectivePolicy in WP 11.3');
  },
});
