import { suiteError } from '@suite/contracts';

import { defineMockHandlers } from '#mock-core/runtime/define';
import { cancelRun, startRun } from '../runs';

// code.run and code.cancel (run-code design §3.1, §5): everything about a run arrives as code.run.event and
// code.run.finished, in the window that started it.

export default defineMockHandlers({
  'code.run': (params, { mock, origin, signal }) => startRun(mock, params, origin, signal),
  'code.cancel': ({ runId }, { mock, origin }) => cancelRun(mock, runId, origin),
  // code.apply (query-lens design §5.5). Owner: C7 (WP 8.7); rejects with UNSUPPORTED until then.
  'code.apply': () => {
    throw suiteError('UNSUPPORTED', 'The mock core gets code.apply in WP 8.7');
  },
});
