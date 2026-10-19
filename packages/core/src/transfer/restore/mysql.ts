import type { RestoreOptions } from '@suite/contracts';

// MySQL and MariaDB restore (WP 2.5 item 5): the mysql or mariadb client reads the dump from stdin. Connection
// settings and the password are in the option file, which must be the first argument. The database travels inside
// --database=, never as a bare argument: one that starts with `-` would be read as an option, and the mysql client
// (8.4) ignores `--`.

export function mysqlRestoreArgs(
  optionFile: string,
  database: string | null,
  options: RestoreOptions,
): string[] {
  const args = [`--defaults-extra-file=${optionFile}`];
  if (!options.stopOnError) args.push('--force');
  args.push(...options.extraArgs);
  if (database !== null) args.push(`--database=${database}`);
  return args;
}
