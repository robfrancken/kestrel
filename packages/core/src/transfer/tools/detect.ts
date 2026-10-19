import { execFile } from 'node:child_process';
import path from 'node:path';

import type { EngineId } from '@suite/contracts';

import { isAbsoluteProgram, realFileSystem, which, type ToolFileSystem } from '#core/util/which';

export { realFileSystem, type ToolFileSystem };

// Finding the engines' own tools (WP 2.5 item 5): the transfer.toolPaths setting, then PATH, then the common install
// locations of each OS (Postgres.app, Homebrew, C:\Program Files\PostgreSQL\*\bin, MySQL and MariaDB installs).

export interface ToolSearch {
  toolPaths: Record<string, string>;
  pathEnv: string | undefined;
  platform: NodeJS.Platform;
  fs: ToolFileSystem;
  /** Windows: %ProgramFiles%. */
  programFiles?: string;
}

/** Version-like folder names, newest first ("17" before "9.6"). */
function newestFirst(names: string[]): string[] {
  const key = (name: string) => (name.match(/\d+/g) ?? []).map(Number);
  return [...names].sort((a, b) => {
    const [x, y] = [key(a), key(b)];
    for (let i = 0; i < Math.max(x.length, y.length); i++) {
      const d = (y[i] ?? -1) - (x[i] ?? -1);
      if (d !== 0) return d;
    }
    return b.localeCompare(a);
  });
}

/** Folders that hold `bin/` directories matching `prefix` under `parent`, newest first. */
function versioned(
  fs: ToolFileSystem,
  parent: string,
  prefix: string,
  join: (...p: string[]) => string,
  bin = 'bin',
) {
  return newestFirst(
    fs.list(parent).filter((name) => name.toLowerCase().startsWith(prefix.toLowerCase())),
  ).map((name) => join(parent, name, bin));
}

/** Install folders searched after PATH, in order. */
export function commonLocations(
  platform: NodeJS.Platform,
  fs: ToolFileSystem,
  programFiles?: string,
): string[] {
  if (platform === 'win32') {
    const join = (...parts: string[]) => path.win32.join(...parts);
    const roots = [programFiles ?? 'C:\\Program Files', 'C:\\Program Files (x86)'];
    return [...new Set(roots)].flatMap((root) => [
      ...versioned(fs, join(root, 'PostgreSQL'), '', join),
      ...versioned(fs, join(root, 'MySQL'), 'MySQL Server', join),
      ...versioned(fs, root, 'MariaDB', join),
    ]);
  }
  const join = (...parts: string[]) => path.posix.join(...parts);
  if (platform === 'darwin')
    return [
      ...versioned(fs, '/Applications/Postgres.app/Contents/Versions', '', join),
      '/opt/homebrew/bin',
      '/usr/local/bin',
      '/opt/homebrew/opt/libpq/bin',
      '/usr/local/opt/libpq/bin',
      ...versioned(fs, '/opt/homebrew/opt', 'postgresql', join),
      ...versioned(fs, '/usr/local/opt', 'postgresql', join),
      '/opt/homebrew/opt/mysql-client/bin',
      '/usr/local/opt/mysql-client/bin',
      ...versioned(fs, '/opt/homebrew/opt', 'mysql', join),
      // Homebrew's mariadb conflicts with its mysql, so next to a MySQL client it stays unlinked in its keg.
      '/opt/homebrew/opt/mariadb/bin',
      '/usr/local/opt/mariadb/bin',
      ...versioned(fs, '/opt/homebrew/opt', 'mariadb@', join),
      ...versioned(fs, '/usr/local/opt', 'mariadb@', join),
      '/usr/local/mysql/bin',
    ];
  return [
    '/usr/bin',
    '/usr/local/bin',
    ...versioned(fs, '/usr/lib/postgresql', '', join),
    ...versioned(fs, '/usr/pgsql', '', join),
    '/usr/local/pgsql/bin',
    '/usr/local/mysql/bin',
  ];
}

/**
 * Where the tool is, and whether the user configured that path (ROB-121: a configured one runs only once approved).
 * The setting counts only when it names an absolute path to a file: a relative or missing one, or a Windows network or
 * device path (never looked at), falls back to PATH and the install folders. Null when the tool is nowhere to be found.
 */
export function findTool(name: string, search: ToolSearch): { file: string; configured: boolean } | null {
  const setting = search.toolPaths[name];
  if (setting && isAbsoluteProgram(setting, search.platform)) {
    // As configured, links not resolved: the approval holds when an upgrade repoints them.
    const file = (search.platform === 'win32' ? path.win32 : path.posix).resolve(setting);
    if (search.fs.isFile(file)) return { file, configured: true };
  }
  const found = which(name, {
    pathEnv: search.pathEnv,
    platform: search.platform,
    fs: search.fs,
    extraDirs: commonLocations(search.platform, search.fs, search.programFiles),
  });
  return found === null ? null : { file: found, configured: false };
}

/** The tool's path, or null when it is nowhere to be found. */
export const locateTool = (name: string, search: ToolSearch): string | null =>
  findTool(name, search)?.file ?? null;

/** A tool's `--version` line and its major version. */
export function parseVersion(text: string): { text: string; major: number | null } {
  const match = /(\d+)\.\d+/.exec(text);
  return { text, major: match ? Number(match[1]) : null };
}

/** The server's major version from ConnectionInfo.serverVersionNumber. */
export function serverMajor(engine: EngineId, versionNumber: number | null): number | null {
  if (versionNumber === null) return null;
  // Postgres 170002 → 17 (90624 → 9); MySQL and MariaDB 80040 → 8, 110802 → 11.
  void engine;
  return Math.floor(versionNumber / 10_000);
}

/** Where the transfer.toolPaths setting is, for notes and hints. */
export const TOOL_PATHS_SETTING = 'Settings → Import and export';

/** What to install for MariaDB, for notes and hints. */
export const MARIADB_TOOLS = "MariaDB's client tools (brew install mariadb on macOS)";

/** MariaDB's own builds of mysql and mysqldump say so in their `--version` line ("… from 11.8.2-MariaDB, client …"). */
export const isMariadbBuild = (versionText: string): boolean => /mariadb/i.test(versionText);

/**
 * pg_dump and pg_restore must be at least the server's major version, and pg_restore no newer than it either: it sends
 * session settings of its own version that an older server rejects (pg_restore 17's SET transaction_timeout fails on
 * Postgres 14, XFER-4), so it must match the server's major. Against MySQL, mysqldump must be no newer than
 * the server's major (mysqldump 9 dumps an 8.4 server with options it rejects, #82). Against MariaDB, MySQL's own
 * mysql and mysqldump must be older than 9: MySQL 9 clients no longer have the mysql_native_password plugin MariaDB
 * accounts sign in with by default (ROB-108); MySQL 8's mysqldump needs --column-statistics=0 there (backup/mysql.ts).
 * Other tools have no rule. `versionText` is the tool's `--version` line.
 */
export function compatibility(
  tool: string,
  toolMajor: number | null,
  server: number | null,
  engine?: EngineId,
  versionText = '',
): { compatible: boolean | null; note?: string } {
  if ((tool === 'mysql' || tool === 'mysqldump') && engine === 'mariadb') {
    if (toolMajor === null) return { compatible: null };
    if (toolMajor < 9 || isMariadbBuild(versionText)) return { compatible: true };
    return {
      compatible: false,
      note:
        `${tool} ${toolMajor} is MySQL's client, which can't sign in to MariaDB; install ${MARIADB_TOOLS}, ` +
        `or set its path in ${TOOL_PATHS_SETTING}.`,
    };
  }
  if (tool === 'mysqldump' && engine === 'mysql') {
    if (toolMajor === null) return { compatible: null };
    if (server === null || toolMajor <= server) return { compatible: true };
    return {
      compatible: false,
      note: `${tool} ${toolMajor} is newer than the server (${server}); install ${tool} ${server}, or set its path.`,
    };
  }
  if (tool !== 'pg_dump' && tool !== 'pg_restore') return { compatible: toolMajor === null ? null : true };
  if (toolMajor === null || server === null) return { compatible: null };
  if (tool === 'pg_restore' && toolMajor > server)
    return {
      compatible: false,
      note: `${tool} ${toolMajor} is newer than the server (${server}); install ${tool} ${server}, or set its path.`,
    };
  if (toolMajor >= server) return { compatible: true };
  return {
    compatible: false,
    note: `${tool} ${toolMajor} is older than the server (${server}); install ${tool} ${server} or newer.`,
  };
}

/** Runs `<tool> --version`. */
export function toolVersion(file: string): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(file, ['--version'], { timeout: 5000, windowsHide: true }, (error, stdout) => {
      resolve(error ? null : (stdout.trim().split(/\r?\n/)[0] ?? null));
    });
  });
}
