import { defineMockHandlers } from '#mock-core/runtime/define';
import { applyRun, cancelRun, startRun } from '../runs';

// code.run, code.apply and code.cancel (run-code design §3.1, §5; query-lens design §5.5): everything about a run
// arrives as code.run.event and code.run.finished, in the window that started it.

export default defineMockHandlers({
  'code.run': (params, { mock, origin, signal }) => startRun(mock, params, origin, signal),
  'code.apply': ({ runId }, { mock, origin, signal }) => applyRun(mock, runId, origin, signal),
  'code.cancel': ({ runId }, { mock, origin }) => cancelRun(mock, runId, origin),
});
