import type { BackupOptions } from '@suite/contracts';

import type { ToolEndpoint } from '../tools/secrets';

// pg_dump (WP 2.5 item 5): plain or custom format, schema-only, data-only, include and exclude tables, no owner, no
// privileges. The password travels in PGPASSWORD (tools/secrets.ts), never here. Every value travels inside its option
// (`--table=…`), so a name a server chose is never read as an option of its own.

/** A libpq connection-string value: quoted, with backslashes and quotes escaped (libpq's appendConnStrVal). */
const connectionValue = (value: string): string => `'${value.replace(/[\\']/g, '\\$&')}'`;

/** --host/--port/--username/--dbname for libpq tools. A socket path is a folder, which libpq takes as the host. */
export function pgConnectionArgs(endpoint: ToolEndpoint, database: string | null): string[] {
  const args = [`--host=${endpoint.socketPath ?? (endpoint.tlsHost || endpoint.host)}`];
  if (endpoint.port !== null) args.push(`--port=${endpoint.port}`);
  if (endpoint.user !== null) args.push(`--username=${endpoint.user}`);
  // libpq reads a --dbname holding `=` or a postgresql:// prefix as connection settings: a database named
  // `host=elsewhere` would move the connection, password and all. As a quoted dbname= value it is only a name.
  if (database !== null) args.push(`--dbname=dbname=${connectionValue(database)}`);
  // Never prompt: a missing password fails instead of hanging the job.
  args.push('--no-password');
  return args;
}

export function pgDumpArgs(
  endpoint: ToolEndpoint,
  database: string | null,
  options: BackupOptions,
  /** Null writes to stdout: a masked clone pipes it straight into the restore tool (WP 13.19c). */
  outFile: string | null,
): string[] {
  const args = [
    ...pgConnectionArgs(endpoint, database),
    ...(outFile === null ? [] : [`--file=${outFile}`]),
    `--format=${options.format === 'custom' ? 'custom' : 'plain'}`,
    '--verbose',
  ];
  if (options.schemaOnly) args.push('--schema-only');
  if (options.dataOnly) args.push('--data-only');
  for (const table of options.includeTables) args.push(`--table=${table}`);
  for (const table of options.excludeTables) args.push(`--exclude-table=${table}`);
  if (options.noOwner) args.push('--no-owner');
  if (options.noPrivileges) args.push('--no-privileges');
  return [...args, ...options.extraArgs];
}
