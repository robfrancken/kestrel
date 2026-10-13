import { execFile } from 'node:child_process';
import { readdirSync, statSync } from 'node:fs';
import path from 'node:path';

import type { EngineId } from '@suite/contracts';

// Finding the engines' own tools (WP 2.5 item 5): the transfer.toolPaths setting, then PATH, then the common install
// locations of each OS (Postgres.app, Homebrew, C:\Program Files\PostgreSQL\*\bin, MySQL and MariaDB installs).

export interface ToolFileSystem {
  isFile: (file: string) => boolean;
  /** Entry names in `dir`; empty when it doesn't exist. */
  list: (dir: string) => string[];
}

export const realFileSystem: ToolFileSystem = {
  isFile: (file) => {
    try {
      return statSync(file).isFile();
    } catch {
      return false;
    }
  },
  list: (dir) => {
    try {
      return readdirSync(dir);
    } catch {
      return [];
    }
  },
};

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
      ...versioned(fs, '/opt/homebrew/opt', 'mariadb', join),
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

/** The tool's path, or null when it is nowhere to be found. */
export function locateTool(name: string, search: ToolSearch): string | null {
  const configured = search.toolPaths[name];
  if (configured && search.fs.isFile(configured)) return configured;
  const windows = search.platform === 'win32';
  const file = windows ? `${name}.exe` : name;
  const join = (...parts: string[]) => (windows ? path.win32 : path.posix).join(...parts);
  const pathDirs = (search.pathEnv ?? '').split(windows ? ';' : ':').filter(Boolean);
  for (const dir of [...pathDirs, ...commonLocations(search.platform, search.fs, search.programFiles)]) {
    const candidate = join(dir, file);
    if (search.fs.isFile(candidate)) return candidate;
  }
  return null;
}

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

/**
 * pg_dump and pg_restore must be at least the server's major version, and pg_restore no newer than it either: it sends
 * session settings of its own version that an older server rejects (pg_restore 17's SET transaction_timeout fails on
 * Postgres 14, XFER-4), so it must match the server's major. Against MySQL, mysqldump must be no newer than
 * the server's major (mysqldump 9 dumps an 8.4 server with options it rejects, #82). Other tools have no rule.
 */
export function compatibility(
  tool: string,
  toolMajor: number | null,
  server: number | null,
  engine?: EngineId,
): { compatible: boolean | null; note?: string } {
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
