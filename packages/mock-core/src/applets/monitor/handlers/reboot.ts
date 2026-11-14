import { defineMockHandlers } from '#mock-core/runtime/define';
import { applyPlan, cancelReboot, planReboot, rebootOf } from '../upkeep';

// monitor.reboot.* in the mock (monitor applet design §4.9, MON-33; 2.61.0): a reboot a minute ahead, cancellable
// until it starts, played through going down, coming back and being checked as monitor.reboot.changed.

export default defineMockHandlers({
  'monitor.reboot.plan': ({ serverId }, { mock }) => planReboot(mock, serverId),
  'monitor.reboot.apply': (params, { mock, origin, signal }) => applyPlan(mock, params, origin, signal),
  'monitor.reboot.cancel': ({ serverId }, { mock }) => cancelReboot(mock, serverId),
  'monitor.reboot.get': ({ serverId }, { mock }) => rebootOf(mock, serverId),
});
