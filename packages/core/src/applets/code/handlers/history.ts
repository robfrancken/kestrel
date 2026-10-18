import { defineHandlers, pendingHandlers } from '#core/server/handlers';
import { exportMarkdown } from '../export';

// code.history.* and code.exportMarkdown (query-lens design §6.1, §6.3). The history methods are C6b's Task 5 (WP
// 8.6b); they reject with UNSUPPORTED until then.
export default defineHandlers({
  ...pendingHandlers('8.6b', [
    'code.history.list',
    'code.history.get',
    'code.history.remove',
    'code.history.clear',
  ]),
  'code.exportMarkdown': ({ path, markdown }) => exportMarkdown(path, markdown),
});
