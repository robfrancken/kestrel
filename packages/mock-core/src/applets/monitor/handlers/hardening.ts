import { defineMockHandlers } from '#mock-core/runtime/define';
import { certificatesOf, hardeningOf } from '../security';
import { accessOf, loginOf, watchedOf } from '../views';

// monitor.hardening.list and monitor.certificates.list in the mock (monitor applet design §4.8, MON-26 and MON-27;
// WP 16.9 for WP 16.15): what the last scan's checks found; the checks that need root are unread through a deploy
// login.

export default defineMockHandlers({
  'monitor.hardening.list': ({ serverId }, { mock }) => {
    const { watched } = watchedOf(mock, serverId);
    return hardeningOf(mock, watched, accessOf(watched.machine, loginOf(mock, watched)).privilege);
  },

  'monitor.certificates.list': ({ serverId }, { mock }) =>
    certificatesOf(mock, watchedOf(mock, serverId).watched),
});
