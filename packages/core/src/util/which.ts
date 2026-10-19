import { readdirSync, statSync } from 'node:fs';
import path from 'node:path';

// One PATH search for every local program the core starts (the backup and restore tools, the pre-connect command).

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

/**
 * Whether `file` is an absolute program path: POSIX `/…`; Windows a drive path (`C:\…`, `C:/…`) only, never rooted
 * without a drive, and never a UNC or device path, whose lookup alone can reach the network.
 */
export function isAbsoluteProgram(file: string, platform: NodeJS.Platform): boolean {
  return platform === 'win32' ? /^[A-Za-z]:[\\/]/.test(file) : file.startsWith('/');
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
