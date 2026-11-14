import { defineMockHandlers } from '#mock-core/runtime/define';
import { eolOf } from '../security';
import { targetOf } from '../views';

// monitor.eol.list in the mock (monitor applet design §4.7, MON-25; WP 16.9 for WP 16.15): a server's OS release and
// runtimes, or the shop Project's; dates only while end-of-life data is on.

export default defineMockHandlers({
  'monitor.eol.list': (target, { mock }) => eolOf(mock, targetOf(mock, target)),
});
