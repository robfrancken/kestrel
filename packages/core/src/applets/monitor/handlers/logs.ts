import { pendingHandlers } from '#core/server/handlers';

// Monitor applet design §4.13: WP 16.5 implements these; until then they reject UNSUPPORTED.
export default pendingHandlers('16.5', [
  'monitor.logs.sources',
  'monitor.logs.setSource',
  'monitor.logs.addSource',
  'monitor.logs.removeSource',
  'monitor.logs.search',
  'monitor.logs.live',
]);
