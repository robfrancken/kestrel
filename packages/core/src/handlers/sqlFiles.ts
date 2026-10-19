import { sqlFilesOf } from '../files';
import { defineHandlers, pendingHandlers } from '../server/handlers';

// sqlFiles.* (database 1.x §6.2), onto the core's SQL files.
export default defineHandlers({
  'sqlFiles.read': ({ path }, { services }) => sqlFilesOf(services).read(path),
  'sqlFiles.write': (params, { services }) => sqlFilesOf(services).write(params),
  'sqlFiles.stat': ({ paths }, { services }) => sqlFilesOf(services).stat(paths),
  ...pendingHandlers('10.4 path grants', ['sqlFiles.forget']),
});
