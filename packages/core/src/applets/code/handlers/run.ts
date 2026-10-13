import { pendingHandlers } from '../../../server/handlers';

// code.run and code.cancel (run-code design §5). Owner: C2 (WP 8.2); these reject with UNSUPPORTED until then.
export default pendingHandlers('8.2', ['code.run', 'code.cancel']);
