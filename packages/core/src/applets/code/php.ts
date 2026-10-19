import { execFile } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

import { suiteError } from '@suite/contracts';

import type { ApproveProgram } from '#core/programs/approve';
import { realFileSystem, type ToolFileSystem } from '#core/transfer/tools/detect';
import { isAbsoluteProgram, which } from '#core/util/which';

// Run-code design §3.3: the local php binary. The code.phpBinary setting wins; '' detects: PATH, then Herd, Homebrew
// and /usr/bin/php. Detection only asks a binary for its version (`php -r 'echo PHP_VERSION;'`). ROB-121: the setting
// is a program the user configured, so it runs nothing, not even that, before they approved it in main's "Run a
// program?" box; a detected php never asks.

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

const phpNotFound = (message: string) =>
  suiteError('TOOL_NOT_FOUND', message, { hint: 'Check the PHP binary setting, or clear it to detect PHP.' });

/**
 * The setting's absolute path: as configured (links not resolved), or a bare name found on PATH as the pre-connect
 * command finds its program. TOOL_NOT_FOUND for a relative path, or one that names no file.
 */
function configuredPhp(setting: string, search: PhpSearch): string {
  const flavour = search.platform === 'win32' ? path.win32 : path.posix;
  const file = isAbsoluteProgram(setting, search.platform)
    ? flavour.resolve(setting)
    : which(setting, { pathEnv: search.pathEnv, platform: search.platform, fs: search.fs });
  if (file === null || !isAbsoluteProgram(file, search.platform) || !search.fs.isFile(file))
    throw phpNotFound('The php binary in Settings could not be found');
  return file;
}

/**
 * The php a local run uses. A non-empty setting must be approved and run (else TOOL_NOT_FOUND, or the approval's
 * rejection); '' detects and gives null when nothing is found.
 */
export async function findPhp(
  setting: string,
  approve: ApproveProgram,
  deps: { run?: typeof phpVersion; search?: PhpSearch } = {},
): Promise<PhpBinary | null> {
  const run = deps.run ?? phpVersion;
  const search = deps.search ?? defaultSearch();
  if (setting !== '') {
    const binary = configuredPhp(setting, search);
    await approve({ use: 'php', name: '', program: binary, args: [] });
    const version = await run(binary);
    if (version === null) throw phpNotFound('The php binary in Settings does not run');
    return { binary, version };
  }
  for (const binary of phpCandidates(search)) {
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
