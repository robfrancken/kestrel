import { closeSync, openSync, readSync } from 'node:fs';

import type { RestoreOptions } from '@suite/contracts';

import { pgConnectionArgs } from '../backup/postgres';
import type { ToolEndpoint } from '../tools/secrets';

// Postgres restore (WP 2.5 item 5): custom-format dumps with pg_restore (clean, create, stop on error), plain SQL
// with psql. Both read the dump from stdin, so the job can report progress in bytes.

/** Whether `file` is a pg_dump custom-format archive (it starts with "PGDMP"). */
export function isCustomDump(file: string): boolean {
  const fd = openSync(file, 'r');
  try {
    const head = Buffer.alloc(5);
    return readSync(fd, head, 0, 5, 0) === 5 && head.toString('latin1') === 'PGDMP';
  } finally {
    closeSync(fd);
  }
}

export function pgRestoreArgs(
  endpoint: ToolEndpoint,
  database: string | null,
  options: RestoreOptions,
): string[] {
  const args = [...pgConnectionArgs(endpoint, database), '--verbose'];
  if (options.clean) args.push('--clean', '--if-exists');
  if (options.createDatabase) args.push('--create');
  if (options.stopOnError) args.push('--exit-on-error');
  return [...args, ...options.extraArgs];
}

export function psqlArgs(endpoint: ToolEndpoint, database: string | null, options: RestoreOptions): string[] {
  const args = [...pgConnectionArgs(endpoint, database), '--no-psqlrc', '--quiet'];
  if (options.stopOnError) args.push('--set', 'ON_ERROR_STOP=1');
  return [...args, ...options.extraArgs];
}
