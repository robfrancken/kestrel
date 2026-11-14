import { defineMockHandlers } from '#mock-core/runtime/define';
import { serverChanged } from '../activity';
import { servicesOf, watchedOf } from '../views';

// monitor.services.* in the mock (monitor applet design §4.4 "Services", MON-6): what the checks read, with the
// user's pins; a pinned unit is watched, and listed even when it is fine.

export default defineMockHandlers({
  'monitor.services.list': ({ serverId }, { mock }) => servicesOf(watchedOf(mock, serverId).watched),

  'monitor.services.pin': ({ serverId, unit, pinned }, { mock }) => {
    const { watched } = watchedOf(mock, serverId);
    watched.pins.set(unit, pinned);
    serverChanged(mock, serverId);
  },
});
