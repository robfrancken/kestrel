import { defineMockHandlers } from '#mock-core/runtime/define';
import { sitesOf } from '../security';
import { watchedOf } from '../views';

// monitor.sites.list in the mock (server observability, 2.64.0; WP 16.22): each site the server serves, as its check
// last answered.
export default defineMockHandlers({
  'monitor.sites.list': ({ serverId }, { mock }) => ({
    sites: sitesOf(mock, watchedOf(mock, serverId).watched),
  }),
});
