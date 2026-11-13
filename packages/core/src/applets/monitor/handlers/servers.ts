import { pendingHandlers } from '#core/server/handlers';

// Monitor applet design §4.13: WP 16.5 implements these; until then they reject UNSUPPORTED.
export default pendingHandlers('16.5', [
  'monitor.servers.list',
  'monitor.servers.watch',
  'monitor.servers.unwatch',
  'monitor.servers.setLogin',
  'monitor.servers.get',
  'monitor.servers.focus',
  'monitor.servers.unfocus',
  'monitor.servers.mute',
  'monitor.servers.deleteData',
  'monitor.servers.check',
]);
