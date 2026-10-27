import { pendingHandlers } from '#core/server/handlers';

// capture.* (capture and snapshot design §8.2, 2.34.0): a site's recorded requests. WP 13.20d implements them.

export default pendingHandlers('13.20d', [
  'capture.requests.list',
  'capture.requests.get',
  'capture.requests.clear',
  'capture.mode.get',
  'capture.mode.set',
  'capture.export',
]);
