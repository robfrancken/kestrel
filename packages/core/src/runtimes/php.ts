import path from 'node:path';

import { suiteError, toolData, type PhpRuntime, type RuntimeWrapper } from '@suite/contracts';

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
import { managedFirst } from './constraints';
import { classifyScript, type RuntimeFileSystem } from './wrappers';

// Run-code design §3.3: the local php binary. The code.phpBinary setting wins; '' detects: PATH, then Herd, Homebrew
// and /usr/bin/php. Detection only asks a binary for its version (`php -r 'echo PHP_VERSION;'`). ROB-121: the setting
// is a program the user configured, so it runs nothing, not even that, before they approved it in main's "Run a
// program?" box; a detected php never asks. Local sites design §6.1: `sites` lists every PHP on the machine instead
// (phpRuntimes), with the same version check. Sites Phase 3 plan §3.1.3: a managed PHP comes after all of those.
// B9: a setting that names a wrapper (Lerd's `php`) runs it as the user asked; it answers through its container, so it
// gets longer for its version, and says which wrapper it is.

export interface PhpBinary {
  binary: string;
  version: string;
  /** The wrapper the setting names, which runs PHP in a container; absent for PHP itself. */
  wrapper?: RuntimeWrapper;
}

/** How long a wrapper may take for its version: it starts PHP in its container first. */
const WRAPPER_VERSION_MS = 20_000;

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

/** The binary's PHP_VERSION, or null when it doesn't run within 5 s (or `timeoutMs`). */
export async function phpVersion(binary: string, timeoutMs?: number): Promise<string | null> {
  const version = await versionOutput(binary, ['-r', 'echo PHP_VERSION;'], timeoutMs);
  return version !== null && /^\d+\.\d+/.test(version) ? version : null;
}

/**
 * Every PHP on this machine (local sites design §3.2): each candidate with its version, source and wrapper, a managed
 * PHP first (hunt 7).
 */
export async function phpRuntimes(
  search: RuntimeSearch = defaultRuntimeSearch(),
  run: typeof phpVersion = phpVersion,
): Promise<PhpRuntime[]> {
  return managedFirst(await runtimesOf(phpRuntimeCandidates(search), search, run));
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
 * The php a local run uses. A non-empty setting must be approved (unless it is exactly a managed runtime's binary) and
 * run (else TOOL_NOT_FOUND, or the approval's rejection), a wrapper too, which comes with its `wrapper`; '' detects, never running a wrapper and running Herd's shim
 * as the binary it picks (runnableCandidate), and gives null when nothing is found.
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
    // Hunt 7, call 1: a PHP {brand} installed itself (its managed runtimes, checked against the manifest's SHA-256) needs
    // no question; the path must be exactly one the runtimes list. Any other program is asked about.
    if (!managedBinaries(search, 'php').includes(binary))
      await approve({ use: 'php', name: '', program: binary, args: [] });
    const found = classifyScript(binary, search.fs, search.platform);
    const wrapper = found.kind === 'wrapper' ? found.wrapper : null;
    const version = await (wrapper === null ? run(binary) : run(binary, WRAPPER_VERSION_MS));
    if (version === null) throw phpNotFound('The php binary in Settings does not run');
    return wrapper === null ? { binary, version } : { binary, version, wrapper };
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
