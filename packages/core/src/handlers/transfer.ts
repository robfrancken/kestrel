import { pathGrantsOf, savedGrantsOf } from '../files';
import { engineUsesFile } from '../runtime/connection-files';
import { defineHandlers } from '../server/handlers';
import { startBackup } from '../transfer/backup';
import { startImportCsv } from '../transfer/csv/import';
import { csvPreview } from '../transfer/csv/preview';
import { startExport } from '../transfer/export/export';
import { startRestore } from '../transfer/restore';
import { startRunSqlFile } from '../transfer/sql-file/run';
import { configOf, toolStatuses } from '../transfer/tools/status';

// transfer.* (spec 02 §5.19). Owner: WP 2.5. Every method that writes goes through the safety gate (origins
// `import`, `sqlFile` and `restore`) before its job starts. Every path is one the user chose (ROB-99): export and
// backup write the save dialog's path (an export of several tables: the directory dialog's folder), the others read
// the open dialog's file; the jobs get its real path. A restore into SQLite replaces the database file with the backup,
// which is a database file too: that one is chosen as a `database` (ROB-121), so nothing chosen to read can become a
// connection's database.

/** Where a SQLite restore's backup file is chosen again. */
const RESTORE_HINT = 'Choose the backup file again in the Restore dialog';

export default defineHandlers({
  'transfer.export': async (params, { services, origin }) => {
    const kind = params.source.kind === 'tables' ? 'folder' : 'write';
    const filePath = await pathGrantsOf(services).require(params.filePath, kind);
    return startExport(services, { ...params, filePath }, origin);
  },
  'transfer.csvPreview': async ({ filePath, options, targetEngine }, { services }) =>
    csvPreview(await pathGrantsOf(services).require(filePath, 'read'), options ?? {}, targetEngine),
  'transfer.importCsv': async (params, { services, origin }) => {
    const filePath = await pathGrantsOf(services).require(params.filePath, 'read');
    return startImportCsv(services, { ...params, filePath }, origin);
  },
  'transfer.runSqlFile': async (params, { services, origin }) => {
    const filePath = await pathGrantsOf(services).require(params.filePath, 'read');
    return startRunSqlFile(services, { ...params, filePath }, origin);
  },
  // ROB-121: a configured tool asks before its `--version` runs, on the window that opened the dialog.
  'transfer.tools': ({ connectionId }, { services, origin, signal }) =>
    toolStatuses(services, connectionId, { windowId: origin.windowId, signal }),
  'transfer.backup': async (params, { services, origin, signal }) => {
    const filePath = await pathGrantsOf(services).require(params.filePath, 'write');
    return startBackup(services, { ...params, filePath }, origin, signal);
  },
  'transfer.restore': async (params, { services, origin, signal }) => {
    const filePath = engineUsesFile(services.drivers, configOf(services, params.connectionId).engine)
      ? await savedGrantsOf(services).require('database', params.filePath, RESTORE_HINT)
      : await pathGrantsOf(services).require(params.filePath, 'read');
    return startRestore(services, { ...params, filePath }, origin, signal);
  },
});
