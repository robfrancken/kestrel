import { defineMockHandlers } from '#mock-core/runtime/define';
import { applyPlan, planRestart } from '../upkeep';

// monitor.restart.* in the mock (monitor applet design §4.9, MON-34; 2.61.0): restarting what needrestart lists.

export default defineMockHandlers({
  'monitor.restart.plan': ({ serverId, units }, { mock }) => planRestart(mock, serverId, units),
  'monitor.restart.apply': (params, { mock, origin, signal }) => applyPlan(mock, params, origin, signal),
});
