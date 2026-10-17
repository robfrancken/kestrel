import { pendingHandlers } from '../server/handlers';

// sqlFiles.* (database 1.x §6.2). Owner: WP 10.4; these reject with UNSUPPORTED until then.
export default pendingHandlers('10.4', ['sqlFiles.read', 'sqlFiles.write', 'sqlFiles.stat']);
