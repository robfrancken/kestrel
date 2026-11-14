import { readdirSync, statSync } from 'node:fs';
import path from 'node:path';

import { currentSandbox, sandboxView } from './host';

// One PATH search for every local program the core starts (the backup and restore tools, the pre-connect command, PHP,
// the editor), and what a program path a user configured may be (ROB-121).

export interface ToolFileSystem {
  isFile: (file: string) => boolean;
  /** Entry names in `dir`; empty when it doesn't exist. */
  list: (dir: string) => string[];
}

/** This machine's file system, as the programs the core starts see it: from a Flatpak, the host's (host.ts). */
export const realFileSystem: ToolFileSystem = {
  isFile: (file) => {
    try {
      return statSync(sandboxView(file, currentSandbox())).isFile();
    } catch {
      return false;
    }
  },
  list: (dir) => {
    try {
      return readdirSync(sandboxView(dir, currentSandbox()));
    } catch {
      return [];
    }
  },
};

/**
 * Whether `file` is an absolute program path: POSIX `/…`; Windows a drive path (`C:\…`, `C:/…`) only, never rooted
 * without a drive, and never a UNC or device path, whose lookup alone can reach the network.
 */
export function isAbsoluteProgram(file: string, platform: NodeJS.Platform): boolean {
  return platform === 'win32' ? /^[A-Za-z]:[\\/]/.test(file) : file.startsWith('/');
}

/** Bare names carry no separator; on Windows `:` counts (`C:aws` is drive-relative). */
export const hasSeparator = (name: string, platform: NodeJS.Platform): boolean =>
  platform === 'win32' ? /[\\/:]/.test(name) : name.includes('/');

/**
 * A configured program's path as given, normalised (path.resolve, links not resolved), when it is absolute
 * (`isAbsoluteProgram`); null otherwise.
 */
export function configuredProgram(setting: string, platform: NodeJS.Platform): string | null {
  if (!isAbsoluteProgram(setting, platform)) return null;
  return (platform === 'win32' ? path.win32 : path.posix).resolve(setting);
}

/**
 * A program of Windows itself (`cmd.exe`, `taskkill.exe`), by its full path in System32, so a same-named file earlier on
 * PATH or in the working folder never runs instead: under %SystemRoot% when that is a drive path, else C:\Windows.
 */
export function windowsSystemProgram(relative: string, env: NodeJS.ProcessEnv = process.env): string {
  const root = env['SystemRoot'] ?? env['SYSTEMROOT'];
  const base = root !== undefined && isAbsoluteProgram(root, 'win32') ? root : 'C:\\Windows';
  return path.win32.join(base, 'System32', relative);
}

/** Install folders a GUI app's PATH misses on macOS and Linux; searched after PATH and appended to the child's. */
export const GUI_EXTRA_DIRS = (home: string) => ['/opt/homebrew/bin', '/usr/local/bin', `${home}/.local/bin`];

/**
 * The PATH a configured program's bare name is found on (and a pre-connect child gets): PATH's absolute folders, then
 * on macOS and Linux GUI_EXTRA_DIRS, each once. Only absolute folders: a relative (or Windows drive-relative) one would
 * find programs in whatever folder the search or the child runs in.
 */
export function programPath(pathEnv: string | undefined, platform: NodeJS.Platform, home: string): string {
  const windows = platform === 'win32';
  const delimiter = windows ? ';' : ':';
  const dirs = [...(pathEnv ?? '').split(delimiter), ...(windows ? [] : GUI_EXTRA_DIRS(home))]
    .map((dir) => (windows ? dir.replace(/^"(.*)"$/, '$1') : dir)) // Windows allows quoted entries
    .filter((dir) => isAbsoluteProgram(dir, platform));
  return [...new Set(dirs)].join(delimiter);
}

export interface WhichSearch {
  pathEnv: string | undefined;
  platform: NodeJS.Platform;
  fs: ToolFileSystem;
  /** Searched after PATH, in order. */
  extraDirs?: readonly string[];
  /** Windows: file extensions tried for a bare name, in order. */
  extensions?: readonly string[];
}

/**
 * The file a bare program name resolves to: the PATH directories in order, then `extraDirs`. A name with a path
 * separator is never searched (null): what an explicit path means is the caller's call.
 */
export function which(name: string, search: WhichSearch): string | null {
  const windows = search.platform === 'win32';
  const flavour = windows ? path.win32 : path.posix;
  if (!name || name.includes('/') || (windows && name.includes('\\'))) return null;
  const extensions = search.extensions ?? ['.exe'];
  const lower = name.toLowerCase();
  const files = windows
    ? [
        ...(extensions.some((ext) => lower.endsWith(ext.toLowerCase())) ? [name] : []),
        ...extensions.map((ext) => name + ext),
      ]
    : [name];
  const pathDirs = (search.pathEnv ?? '').split(windows ? ';' : ':').filter(Boolean);
  for (const dir of [...pathDirs, ...(search.extraDirs ?? [])])
    for (const file of files) {
      const candidate = flavour.join(dir, file);
      if (search.fs.isFile(candidate)) return candidate;
    }
  return null;
}
