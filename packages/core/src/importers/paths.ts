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
