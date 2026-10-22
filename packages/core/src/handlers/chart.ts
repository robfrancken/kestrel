import { pendingHandlers } from '../server/handlers';

// chart.* (WP 5.15 PR 1): frozen for WP 5.15's core PR, which replaces this stub.
export default pendingHandlers('5.15', ['chart.data', 'chart.export']);
