import { execFile } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

import { suiteError } from '@suite/contracts';

import { realFileSystem, type ToolFileSystem } from '../../transfer/tools/detect';

// Run-code design §3.3: the local php binary. The code.phpBinary setting wins; '' detects: PATH, then Herd, Homebrew
// and /usr/bin/php. Detection only asks a binary for its version (`php -r 'echo PHP_VERSION;'`).

export interface PhpBinary {
  binary: string;
  version: string;
}

export interface PhpSearch {
  pathEnv: string | undefined;
  platform: NodeJS.Platform;
  home: string;
  fs: ToolFileSystem;
}

const defaultSearch = (): PhpSearch => ({
  pathEnv: process.env['PATH'],
  platform: process.platform,
  home: os.homedir(),
  fs: realFileSystem,
});

/** Where php may live, in the order detection tries them; only files that exist, each once. */
export function phpCandidates(search: PhpSearch): string[] {
  const windows = search.platform === 'win32';
  const join = (...parts: string[]) => (windows ? path.win32 : path.posix).join(...parts);
  const onPath = (search.pathEnv ?? '')
    .split(windows ? ';' : ':')
    .filter(Boolean)
    .map((dir) => join(dir, windows ? 'php.exe' : 'php'));
  const known = windows
    ? [join(search.home, '.config', 'herd', 'bin', 'php.bat')]
    : search.platform === 'darwin'
      ? [
          join(search.home, 'Library', 'Application Support', 'Herd', 'bin', 'php'),
          '/opt/homebrew/bin/php',
          '/usr/local/bin/php',
          '/usr/bin/php',
        ]
      : ['/usr/local/bin/php', '/usr/bin/php'];
  return [...new Set([...onPath, ...known])].filter((file) => search.fs.isFile(file));
}

/** The binary's PHP_VERSION, or null when it doesn't run within 5 s. */
export function phpVersion(binary: string): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(binary, ['-r', 'echo PHP_VERSION;'], { timeout: 5000, windowsHide: true }, (error, stdout) => {
      const version = stdout.trim();
      resolve(error || !/^\d+\.\d+/.test(version) ? null : version);
    });
  });
}

/**
 * The php a local run uses. A non-empty setting must run (else TOOL_NOT_FOUND); '' detects and gives null when
 * nothing is found.
 */
export async function findPhp(
  setting: string,
  deps: { run?: typeof phpVersion; search?: PhpSearch } = {},
): Promise<PhpBinary | null> {
  const run = deps.run ?? phpVersion;
  if (setting !== '') {
    const version = await run(setting);
    if (version === null)
      throw suiteError('TOOL_NOT_FOUND', 'The php binary in Settings does not run', {
        hint: 'Check the PHP binary setting, or clear it to detect PHP.',
      });
    return { binary: setting, version };
  }
  for (const binary of phpCandidates(deps.search ?? defaultSearch())) {
    const version = await run(binary);
    if (version !== null) return { binary, version };
  }
  return null;
}

/** PHP_VERSION's major.minor as a number to compare, e.g. '8.1.2' → 801. */
export function phpVersionId(version: string): number {
  const [major = 0, minor = 0] = version.split('.').map((part) => Number.parseInt(part, 10) || 0);
  return major * 100 + minor;
}
