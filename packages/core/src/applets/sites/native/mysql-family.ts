import { brand } from '@suite/brand';

import { sitesError } from '../view';
import {
  configValue,
  inside,
  runtimeRoot,
  sibling,
  withoutEnv,
  type Argv,
  type ConfigFile,
  type NativeContext,
} from './config';

// What MySQL and MariaDB share (local sites Phase 3 plan §3.3): the option file {brand} writes before every start, read
// with --defaults-file so no my.cnf of the user's or the system's is, the shutdown over TCP that stops them, and the
// variables they and their clients read that never reach them.

/** MYSQL_PWD, MYSQL_TCP_PORT, MYSQL_HOME, MARIADB_HOME, LIBMYSQL_ENABLE_CLEARTEXT_PLUGIN, and UMASK, UMASK_DIR. */
const ENV_PREFIXES = ['MYSQL_', 'MARIADB_', 'LIBMYSQL_', 'UMASK'] as const;

export const mysqlFamilyEnv = (base: NodeJS.ProcessEnv): NodeJS.ProcessEnv => withoutEnv(base, ENV_PREFIXES);

export const optionFile = (ctx: NativeContext): string => inside(ctx, ctx.dir, 'my.cnf');

/** secure_file_priv: the only folder LOAD DATA and SELECT … INTO OUTFILE may touch. */
export const filesFolder = (ctx: NativeContext): string => inside(ctx, ctx.dir, 'files');

/**
 * A path as an option file reads it: double-quoted, with forward slashes on Windows and a POSIX backslash doubled. An
 * option file can't hold a double quote in a quoted value, so a folder with one is refused.
 */
function optionPath(ctx: NativeContext, file: string): string {
  if (configValue(ctx, file).includes('"'))
    throw sitesError(
      'INVALID_INPUT',
      `${ctx.id}’s folder has a character its config can’t hold`,
      'unsafeArgument',
    );
  return `"${ctx.platform === 'win32' ? file.replaceAll('\\', '/') : file.replaceAll('\\', '\\\\')}"`;
}

/**
 * The [mysqld] section: 127.0.0.1 only, LOAD DATA LOCAL off, file access kept to the instance's files folder, the
 * socket and pid file in its run folder (no socket on Windows, where named pipes and shared memory are off too), and
 * MySQL's X Protocol off. There is no skip-name-resolve: root@localhost is the only account, and the server takes a
 * loopback client for localhost, without a DNS lookup, only while it resolves names.
 */
export function optionFileOf(ctx: NativeContext, server: 'mysqld' | 'mariadbd'): ConfigFile {
  const windows = ctx.platform === 'win32';
  const lines = [
    `# Written by ${brand.name} before every start: connections from this computer only, and no passwords.`,
    '[mysqld]',
    `basedir=${optionPath(ctx, runtimeRoot(ctx))}`,
    `datadir=${optionPath(ctx, ctx.data)}`,
    'bind-address=127.0.0.1',
    `port=${ctx.port}`,
    ...(windows ? [] : [`socket=${optionPath(ctx, inside(ctx, ctx.run, `${server}.sock`))}`]),
    `pid-file=${optionPath(ctx, inside(ctx, ctx.run, `${server}.pid`))}`,
    'local_infile=0',
    `secure_file_priv=${optionPath(ctx, filesFolder(ctx))}`,
    ...(server === 'mysqld' ? ['mysqlx=OFF'] : []),
    ...(windows ? ['named_pipe=OFF', 'shared_memory=OFF'] : []),
    '',
  ];
  return { file: optionFile(ctx), text: lines.join('\n') };
}

/** The admin client's shutdown, over TCP to 127.0.0.1 as root, reading no option file. */
export const adminShutdown = (ctx: NativeContext, admin: 'mysqladmin' | 'mariadb-admin'): Argv => [
  sibling(ctx, admin),
  '--no-defaults',
  '--protocol=TCP',
  '-h',
  '127.0.0.1',
  '-P',
  String(ctx.port),
  '-u',
  'root',
  'shutdown',
];
