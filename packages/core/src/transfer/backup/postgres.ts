import type { BackupOptions } from '@suite/contracts';

import type { ToolEndpoint } from '../tools/secrets';

// pg_dump (WP 2.5 item 5): plain or custom format, schema-only, data-only, include and exclude tables, no owner, no
// privileges. The password travels in PGPASSWORD (tools/secrets.ts), never here.

/** --host/--port/--username/--dbname for libpq tools. A socket path is a folder, which libpq takes as the host. */
export function pgConnectionArgs(endpoint: ToolEndpoint, database: string | null): string[] {
  const args = ['--host', endpoint.socketPath ?? endpoint.host];
  if (endpoint.port !== null) args.push('--port', String(endpoint.port));
  if (endpoint.user !== null) args.push('--username', endpoint.user);
  if (database !== null) args.push('--dbname', database);
  // Never prompt: a missing password fails instead of hanging the job.
  args.push('--no-password');
  return args;
}

export function pgDumpArgs(
  endpoint: ToolEndpoint,
  database: string | null,
  options: BackupOptions,
  outFile: string,
): string[] {
  const args = [
    ...pgConnectionArgs(endpoint, database),
    '--file',
    outFile,
    '--format',
    options.format === 'custom' ? 'custom' : 'plain',
    '--verbose',
  ];
  if (options.schemaOnly) args.push('--schema-only');
  if (options.dataOnly) args.push('--data-only');
  for (const table of options.includeTables) args.push('--table', table);
  for (const table of options.excludeTables) args.push('--exclude-table', table);
  if (options.noOwner) args.push('--no-owner');
  if (options.noPrivileges) args.push('--no-privileges');
  return [...args, ...options.extraArgs];
}
