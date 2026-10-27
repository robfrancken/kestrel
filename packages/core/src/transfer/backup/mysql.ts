import type { BackupOptions, EngineId } from '@suite/contracts';

import { isMariadbBuild, parseVersion } from '../tools/detect';
import type { ToolEndpoint } from '../tools/secrets';

// mysqldump and mariadb-dump (WP 2.5 item 5): single transaction, routines, triggers, events, no data, include and
// exclude tables. Against MySQL, GTID_PURGED is left out of the dump; against MariaDB, MySQL's own mysqldump skips
// column statistics. Connection settings and the password are in the option file (tools/secrets.ts), which must be the
// first argument. The database and tables follow `--`, where both tools stop reading options, so a name a server chose
// is never read as one; the user's own extra arguments stay before it.

/** Options the chosen tool needs against the server, besides the user's own. */
export interface DumpToolFlags {
  gtidPurgedOff?: boolean;
  columnStatisticsOff?: boolean;
}

/** The flags for `tool` (its name and `--version` line) against an `engine` server. */
export function dumpToolFlags(
  engine: EngineId,
  tool: { name: string; version: string | null },
): Required<DumpToolFlags> {
  const version = tool.version ?? '';
  const mysql8 =
    tool.name === 'mysqldump' && !isMariadbBuild(version) && (parseVersion(version).major ?? 0) >= 8;
  return {
    gtidPurgedOff: tool.name === 'mysqldump' && engine === 'mysql',
    columnStatisticsOff: engine === 'mariadb' && mysql8,
  };
}

export function mysqlDumpArgs(
  optionFile: string,
  endpoint: ToolEndpoint,
  database: string,
  options: BackupOptions,
  /** Null writes to stdout: a masked clone pipes it straight into the client (WP 13.19c). */
  outFile: string | null,
  tool: DumpToolFlags = {},
): string[] {
  void endpoint;
  const args = [`--defaults-extra-file=${optionFile}`];
  if (outFile !== null) args.push(`--result-file=${outFile}`);
  // MySQL's mysqldump writes SET @@GLOBAL.GTID_PURGED on servers with GTIDs, which fails when the dump is restored
  // into another database of a server that already has them; MariaDB's tools have no such option.
  if (tool.gtidPurgedOff) args.push('--set-gtid-purged=OFF');
  // MySQL's mysqldump 8.0 and newer reads information_schema.COLUMN_STATISTICS, which MariaDB doesn't have, and
  // exits with code 2 (ROB-111); MariaDB's tools and MySQL's older ones don't know the option.
  if (tool.columnStatisticsOff) args.push('--column-statistics=0');
  if (options.singleTransaction) args.push('--single-transaction');
  if (options.routines) args.push('--routines');
  args.push(options.triggers ? '--triggers' : '--skip-triggers');
  if (options.events) args.push('--events');
  if (options.schemaOnly) args.push('--no-data');
  if (options.dataOnly) args.push('--no-create-info');
  for (const table of options.excludeTables) args.push(`--ignore-table=${database}.${table}`);
  return [...args, ...options.extraArgs, '--', database, ...options.includeTables];
}
