import { pendingHandlers } from '../../../server/handlers';

// code.environments.* (run-code design §5). Owner: C2 (WP 8.2); these reject with UNSUPPORTED until then.
export default pendingHandlers('8.2', ['code.environments.list', 'code.environments.save']);
