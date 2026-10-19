import { closeSync, openSync, readSync } from 'node:fs';

import type { RestoreOptions } from '@suite/contracts';

import { pgConnectionArgs } from '../backup/postgres';
import type { ToolEndpoint } from '../tools/secrets';

// Postgres restore (WP 2.5 item 5): custom-format dumps with pg_restore (clean, stop on error; the job creates the
// database), plain SQL with psql reading stdin, so the job reports progress in bytes.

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

/**
 * pg_restore into `database`. Never --create: that restores into the database named inside the archive, not the
 * target the confirmation names, so the job creates the target itself. The archive is a file argument because
 * pg_restore seeks in it (a pipe fails when the restore order differs from the archive order); it follows `--`, so a
 * path that starts with `-` is still a file.
 */
export function pgRestoreArgs(
  endpoint: ToolEndpoint,
  database: string | null,
  options: RestoreOptions,
  archive: string,
): string[] {
  const args = [...pgConnectionArgs(endpoint, database), '--verbose'];
  if (options.clean) args.push('--clean', '--if-exists');
  if (options.stopOnError) args.push('--exit-on-error');
  return [...args, ...options.extraArgs, '--', archive];
}

export function psqlArgs(endpoint: ToolEndpoint, database: string | null, options: RestoreOptions): string[] {
  const args = [...pgConnectionArgs(endpoint, database), '--no-psqlrc', '--quiet'];
  if (options.stopOnError) args.push('--set=ON_ERROR_STOP=1');
  return [...args, ...options.extraArgs];
}
