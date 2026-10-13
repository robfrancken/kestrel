import { pendingHandlers } from '../server/handlers';

// projects.* (suite integration design §4). Owner: I2 (WP 7.2); these reject with UNSUPPORTED until then.
export default pendingHandlers('7.2', [
  'projects.list',
  'projects.get',
  'projects.detect',
  'projects.create',
  'projects.update',
  'projects.remove',
  'projects.writeFile',
  'projects.link',
  'projects.unlink',
  'projects.resolve',
]);
