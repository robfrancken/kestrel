import { homedir } from 'node:os';
import path from 'node:path';

import type { ImportEnvironment } from './types';

// Where apps keep their data, derived from an injectable home directory and platform. SUITE_IMPORT_HOME and
// SUITE_IMPORT_PLATFORM override them (tests and manual checks against fixture homes); nothing else reads them.

export function importEnvironment(env: Record<string, string | undefined> = process.env): ImportEnvironment {
  return {
    home: env['SUITE_IMPORT_HOME'] || homedir(),
    platform: (env['SUITE_IMPORT_PLATFORM'] || process.platform) as NodeJS.Platform,
  };
}

/** The per-user application data folder: Application Support, %APPDATA% (Roaming) or $XDG_CONFIG_HOME's default. */
export function appDataDir(env: ImportEnvironment): string {
  if (env.platform === 'darwin') return path.join(env.home, 'Library', 'Application Support');
  if (env.platform === 'win32') return path.join(env.home, 'AppData', 'Roaming');
  return path.join(env.home, '.config');
}

/** Where XDG puts application data on Linux ($XDG_DATA_HOME's default). */
export const xdgDataDir = (env: ImportEnvironment): string => path.join(env.home, '.local', 'share');

/**
 * The folders in a macOS home that the system asks the user about before an app reads them (TCC): other apps'
 * containers (macOS 14) and group containers (macOS 15), iCloud Drive, Desktop, Documents and Downloads (10.15).
 */
const MACOS_ASKS_FIRST = [
  ['Library', 'Containers'],
  ['Library', 'Group Containers'],
  ['Library', 'Mobile Documents'],
  ['Desktop'],
  ['Documents'],
  ['Downloads'],
].map((parts) => path.join(...parts));

/**
 * Whether macOS asks the user before {brand} reads `file`. Such a read waits for an answer the core can't show, so
 * detection never reads there; the file is read only once the user chose it in the open dialog (ROB-129).
 */
export function macosAsksFirst(env: ImportEnvironment, file: string): boolean {
  if (env.platform !== 'darwin') return false;
  const relative = path.relative(env.home, file);
  return MACOS_ASKS_FIRST.some((folder) => relative === folder || relative.startsWith(folder + path.sep));
}
