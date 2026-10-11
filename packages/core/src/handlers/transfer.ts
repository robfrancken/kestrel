import { defineHandlers } from '../server/handlers';
import { startBackup } from '../transfer/backup';
import { startImportCsv } from '../transfer/csv/import';
import { csvPreview } from '../transfer/csv/preview';
import { startExport } from '../transfer/export/export';
import { startRestore } from '../transfer/restore';
import { startRunSqlFile } from '../transfer/sql-file/run';
import { toolStatuses } from '../transfer/tools/status';

// transfer.* (spec 02 §5.19). Owner: WP 2.5. Every method that writes goes through the safety gate (origins
// `import`, `sqlFile` and `restore`) before its job starts.
export default defineHandlers({
  'transfer.export': (params, { services, origin }) => startExport(services, params, origin),
  'transfer.csvPreview': ({ filePath, options, targetEngine }) =>
    csvPreview(filePath, options ?? {}, targetEngine),
  'transfer.importCsv': (params, { services, origin }) => startImportCsv(services, params, origin),
  'transfer.runSqlFile': (params, { services, origin }) => startRunSqlFile(services, params, origin),
  'transfer.tools': ({ connectionId }, { services }) => toolStatuses(services, connectionId),
  'transfer.backup': (params, { services, origin }) => startBackup(services, params, origin),
  'transfer.restore': (params, { services, origin }) => startRestore(services, params, origin),
});
