import { defineHandlers, pendingHandlers } from '../server/handlers';

// WP 0.2 stub (spec 02 §6.4). WP 2.5 owns this file and replaces it with the real handlers.
export default defineHandlers(
  pendingHandlers('2.5', [
    'transfer.export',
    'transfer.csvPreview',
    'transfer.importCsv',
    'transfer.runSqlFile',
    'transfer.tools',
    'transfer.backup',
    'transfer.restore',
  ]),
);
