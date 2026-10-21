import { pendingHandlers } from '../server/handlers';

// explain.* (WP 4.1 and WP 5.9 PR A): frozen for WP 5.9 (explain.plan, explain.export) and WP 5.10
// (explain.running), which replace these stubs.
export default {
  ...pendingHandlers('5.9', ['explain.plan', 'explain.export']),
  ...pendingHandlers('5.10', ['explain.running']),
};
