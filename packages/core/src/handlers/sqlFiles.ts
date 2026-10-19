import { sqlFilesOf } from '../files';
import { defineHandlers } from '../server/handlers';

// sqlFiles.* (database 1.x §6.2), onto the core's SQL files.
export default defineHandlers({
  'sqlFiles.read': ({ path }, { services }) => sqlFilesOf(services).read(path),
  'sqlFiles.write': (params, { services }) => sqlFilesOf(services).write(params),
  'sqlFiles.stat': ({ paths }, { services }) => sqlFilesOf(services).stat(paths),
});
