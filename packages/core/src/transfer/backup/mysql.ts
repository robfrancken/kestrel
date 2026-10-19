import type { BackupOptions } from '@suite/contracts';

import type { ToolEndpoint } from '../tools/secrets';

// mysqldump and mariadb-dump (WP 2.5 item 5): single transaction, routines, triggers, events, no data, include and
// exclude tables. Against MySQL, GTID_PURGED is left out of the dump. Connection settings and the password are in the option file (tools/secrets.ts), which must be the
// first argument. The database and tables follow `--`, where both tools stop reading options, so a name a server chose
// is never read as one; the user's own extra arguments stay before it.

export function mysqlDumpArgs(
  optionFile: string,
  endpoint: ToolEndpoint,
  database: string,
  options: BackupOptions,
  outFile: string,
  tool: { gtidPurgedOff?: boolean } = {},
): string[] {
  void endpoint;
  const args = [`--defaults-extra-file=${optionFile}`, `--result-file=${outFile}`];
  // MySQL's mysqldump writes SET @@GLOBAL.GTID_PURGED on servers with GTIDs, which fails when the dump is restored
  // into another database of a server that already has them; MariaDB's tools have no such option.
  if (tool.gtidPurgedOff) args.push('--set-gtid-purged=OFF');
  if (options.singleTransaction) args.push('--single-transaction');
  if (options.routines) args.push('--routines');
  args.push(options.triggers ? '--triggers' : '--skip-triggers');
  if (options.events) args.push('--events');
  if (options.schemaOnly) args.push('--no-data');
  if (options.dataOnly) args.push('--no-create-info');
  for (const table of options.excludeTables) args.push(`--ignore-table=${database}.${table}`);
  return [...args, ...options.extraArgs, '--', database, ...options.includeTables];
}
