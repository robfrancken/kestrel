import { pendingHandlers } from '../server/handlers';

// egress.* (suite principles §3.4). Owner: F2 (WP 11.2); these reject with UNSUPPORTED until then.
export default pendingHandlers('11.2', ['egress.ledger', 'egress.export']);
