import path from 'node:path';

import { suiteError, toolData, type PhpRuntime } from '@suite/contracts';

import type { ApproveProgram } from '#core/programs/approve';
import { configuredProgram, programPath, which } from '#core/util/which';
import {
  defaultRuntimeSearch,
  managedBinaries,
  phpRuntimeCandidates,
  runnableCandidate,
  runtimesOf,
  versionOutput,
  type RuntimeSearch,
} from './candidates';
import type { RuntimeFileSystem } from './wrappers';

// Run-code design §3.3: the local php binary. The code.phpBinary setting wins; '' detects: PATH, then Herd, Homebrew
// and /usr/bin/php. Detection only asks a binary for its version (`php -r 'echo PHP_VERSION;'`). ROB-121: the setting
// is a program the user configured, so it runs nothing, not even that, before they approved it in main's "Run a
// program?" box; a detected php never asks. Local sites design §6.1: `sites` lists every PHP on the machine instead
// (phpRuntimes), with the same version check. Sites Phase 3 plan §3.1.3: a managed PHP comes after all of those.

export interface PhpBinary {
  binary: string;
  version: string;
}

export interface PhpSearch {
  pathEnv: string | undefined;
  platform: NodeJS.Platform;
  home: string;
  fs: RuntimeFileSystem;
  /** The data folder of the managed runtimes; absent or null: none. */
  managedRoot?: string | null;
}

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
  const managed = managedBinaries(search, 'php');
  return [...new Set([...onPath, ...known, ...managed])].filter((file) => search.fs.isFile(file));
}

/** The binary's PHP_VERSION, or null when it doesn't run within 5 s. */
export async function phpVersion(binary: string): Promise<string | null> {
  const version = await versionOutput(binary, ['-r', 'echo PHP_VERSION;']);
  return version !== null && /^\d+\.\d+/.test(version) ? version : null;
}

/** Every PHP on this machine (local sites design §3.2): each candidate with its version, source and wrapper. */
export function phpRuntimes(
  search: RuntimeSearch = defaultRuntimeSearch(),
  run: typeof phpVersion = phpVersion,
): Promise<PhpRuntime[]> {
  return runtimesOf(phpRuntimeCandidates(search), search, run);
}

const phpNotFound = (message: string) =>
  suiteError('TOOL_NOT_FOUND', message, {
    hint: 'Check the PHP binary setting, or clear it to detect PHP.',
    data: { ...toolData('php') },
  });

/**
 * The setting's absolute path: as configured (links not resolved), or a bare name found as the pre-connect command
 * finds its program, on PATH's absolute folders and then the install folders a GUI app's PATH misses. TOOL_NOT_FOUND
 * for a relative path, or one that names no file.
 */
function configuredPhp(setting: string, search: PhpSearch): string {
  const { platform, fs } = search;
  const file =
    configuredProgram(setting, platform) ??
    which(setting, { pathEnv: programPath(search.pathEnv, platform, search.home), platform, fs });
  if (file === null || !fs.isFile(file)) throw phpNotFound('The php binary in Settings could not be found');
  return file;
}

/**
 * The php a local run uses. A non-empty setting must be approved and run (else TOOL_NOT_FOUND, or the approval's
 * rejection); '' detects, never running a wrapper and running Herd's shim as the binary it picks (runnableCandidate),
 * and gives null when nothing is found.
 */
export async function findPhp(
  setting: string,
  approve: ApproveProgram,
  deps: { run?: typeof phpVersion; search?: PhpSearch } = {},
): Promise<PhpBinary | null> {
  const run = deps.run ?? phpVersion;
  const search = deps.search ?? defaultRuntimeSearch();
  if (setting !== '') {
    const binary = configuredPhp(setting, search);
    await approve({ use: 'php', name: '', program: binary, args: [] });
    const version = await run(binary);
    if (version === null) throw phpNotFound('The php binary in Settings does not run');
    return { binary, version };
  }
  for (const candidate of phpCandidates(search)) {
    const runnable = runnableCandidate(candidate, search);
    if (runnable === null || runnable.wrapper !== null) continue;
    const version = await run(runnable.binary);
    if (version !== null) return { binary: runnable.binary, version };
  }
  return null;
}

/** PHP_VERSION's major.minor as a number to compare, e.g. '8.1.2' → 801. */
export function phpVersionId(version: string): number {
  const [major = 0, minor = 0] = version.split('.').map((part) => Number.parseInt(part, 10) || 0);
  return major * 100 + minor;
}
