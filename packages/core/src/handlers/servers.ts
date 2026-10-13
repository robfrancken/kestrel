import { pendingHandlers } from '../server/handlers';

// servers.* (suite integration design §4). Owner: I2 (WP 7.2); these reject with UNSUPPORTED until then.
export default pendingHandlers('7.2', [
  'servers.list',
  'servers.get',
  'servers.create',
  'servers.update',
  'servers.remove',
  'servers.test',
]);
