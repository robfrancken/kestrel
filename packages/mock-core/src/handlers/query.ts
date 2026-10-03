import { defineMockHandlers } from '../runtime/define';
import { cancelRun, startRun } from '../runtime/runner';

export default defineMockHandlers({
  'query.run': (params, { mock, origin }) => startRun(mock, origin, params),
  'query.cancel': ({ runId }, { mock }) => cancelRun(mock, runId),
});
