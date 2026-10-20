import { pendingHandlers } from '../server/handlers';

// explain.* (WP 4.1): frozen for WP 5.9 (explain.plan) and WP 5.10 (explain.running), which replace these stubs.
export default {
  ...pendingHandlers('5.9', ['explain.plan']),
  ...pendingHandlers('5.10', ['explain.running']),
};
