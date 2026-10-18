import { pendingHandlers } from '#core/server/handlers';

// code.history.* and code.exportMarkdown (query-lens design §6.1, §6.3). Owner: C6b (WP 8.6b); these reject with
// UNSUPPORTED until then.
export default pendingHandlers('8.6b', [
  'code.history.list',
  'code.history.get',
  'code.history.remove',
  'code.history.clear',
  'code.exportMarkdown',
]);
