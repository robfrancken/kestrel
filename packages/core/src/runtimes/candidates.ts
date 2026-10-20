import { execFile } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

import type { NodeSource, PhpSource, RuntimeWrapper } from '@suite/contracts';

import { isAbsoluteProgram } from '#core/util/which';
import { compareVersions } from './constraints';
import { childEnv } from './env';
import { classifyScript, realRuntimeFileSystem, type RuntimeFileSystem } from './wrappers';

// Local sites design §3.2: where each OS keeps PHP and Node. PATH comes first, in its own order, then the install
// folders of the table; each file is listed once, only when it exists, with the install it belongs to. Discovery reads
// folders and a script's first 4 KB, and runs a candidate only with its version flag, through execFile.

export interface RuntimeSearch {
  pathEnv: string | undefined;
  platform: NodeJS.Platform;
  home: string;
  /** For the folders a variable moves: SCOOP, APPDATA, NVM_DIR, MISE_DATA_DIR, FNM_DIR, VOLTA_HOME, XDG_DATA_HOME, … */
  env: NodeJS.ProcessEnv;
  fs: RuntimeFileSystem;
}

export const defaultRuntimeSearch = (): RuntimeSearch => ({
  pathEnv: process.env['PATH'],
  platform: process.platform,
  home: os.homedir(),
  env: process.env,
  fs: realRuntimeFileSystem,
});

export interface Candidate<S extends string> {
  binary: string;
  source: S;
}

/** Folder names newest first: `php@8.5` before `php@8.3`, `v22.1.0` before `v20.11.0`; a name without one last. */
function newestFirst(names: string[]): string[] {
  const version = (name: string) => {
    const dotted = /\d+(?:\.\d+)+/.exec(name)?.[0];
    const compact = /^php(\d)(\d+)$/i.exec(name); // MacPorts' and Herd's php83
    return dotted ?? (compact ? `${compact[1]}.${compact[2]}` : (/\d+/.exec(name)?.[0] ?? ''));
  };
  return [...names].sort((a, b) => compareVersions(version(b), version(a)) || (a < b ? -1 : 1));
}

/** The search's path helpers for its OS. */
function finder(search: RuntimeSearch) {
  const windows = search.platform === 'win32';
  const flavour = windows ? path.win32 : path.posix;
  return {
    windows,
    join: (...parts: string[]) => flavour.join(...parts),
    /** A variable's non-empty value; Windows names have no case. */
    env: (name: string): string | undefined => {
      const key = windows
        ? Object.keys(search.env).find((variable) => variable.toUpperCase() === name.toUpperCase())
        : name;
      return (key === undefined ? undefined : search.env[key]) || undefined;
    },
    /** `dir`'s entries that match `pattern`, newest first, each joined with `rest`. */
    each: (dir: string, pattern: RegExp, ...rest: string[]) =>
      newestFirst(search.fs.list(dir).filter((name) => pattern.test(name))).map((name) =>
        flavour.join(dir, name, ...rest),
      ),
  };
}

/**
 * Each PATH folder's `names`, then the `known` installs, in order. A file is listed once (Windows ignores case) and
 * only when it exists; a PATH file that is a known install keeps that install's source. PATH's relative folders are
 * skipped: they would find programs in whatever folder the core runs in.
 */
function listed<S extends string>(
  search: RuntimeSearch,
  names: readonly string[],
  known: ReadonlyArray<readonly [S, readonly string[]]>,
): Array<Candidate<S | 'path'>> {
  const { windows, join } = finder(search);
  const key = (file: string) => (windows ? file.toLowerCase() : file);
  const sources = new Map<string, S>();
  for (const [source, files] of known)
    for (const file of files) if (!sources.has(key(file))) sources.set(key(file), source);
  const onPath = (search.pathEnv ?? '')
    .split(windows ? ';' : ':')
    .map((dir) => (windows ? dir.replace(/^"(.*)"$/, '$1') : dir)) // Windows allows quoted entries
    .filter((dir) => isAbsoluteProgram(dir, search.platform))
    .flatMap((dir) => names.map((name) => join(dir, name)));
  const seen = new Set<string>();
  const candidates: Array<Candidate<S | 'path'>> = [];
  for (const binary of [...onPath, ...known.flatMap(([, files]) => files)]) {
    if (seen.has(key(binary)) || !search.fs.isFile(binary)) continue;
    seen.add(key(binary));
    candidates.push({ binary, source: sources.get(key(binary)) ?? 'path' });
  }
  return candidates;
}

/** Where PHP may live on this OS (§3.2), with each candidate's source. */
export function phpRuntimeCandidates(search: RuntimeSearch): Array<Candidate<PhpSource>> {
  const { windows, join, env, each } = finder(search);
  if (windows) {
    const herd = join(search.home, '.config', 'herd', 'bin');
    const scoop = join(env('SCOOP') ?? join(search.home, 'scoop'), 'apps');
    return listed(
      search,
      ['php.exe', 'php.bat', 'php.cmd'],
      [
        ['herd', [join(herd, 'php.bat'), ...each(herd, /^php\d+$/i, 'php.exe')]],
        ['scoop', each(scoop, /^php/i, 'current', 'php.exe')],
        ['laragon', each('C:\\laragon\\bin\\php', /./, 'php.exe')],
        ['xampp', ['C:\\xampp\\php\\php.exe']],
      ],
    );
  }
  if (search.platform === 'darwin') {
    const herd = join(search.home, 'Library', 'Application Support', 'Herd', 'bin');
    const kegs = (opt: string) => each(opt, /^php@\d+\.\d+$/, 'bin', 'php');
    const homebrew = [
      '/opt/homebrew/bin/php',
      '/usr/local/bin/php',
      ...kegs('/opt/homebrew/opt'),
      ...kegs('/usr/local/opt'),
    ];
    return listed(
      search,
      ['php'],
      [
        ['herd', [join(herd, 'php'), ...each(herd, /^php\d+$/)]],
        ['homebrew', homebrew],
        ['macports', ['/opt/local/bin/php', ...each('/opt/local/bin', /^php\d+$/)]],
        ['system', ['/usr/bin/php']],
      ],
    );
  }
  const distro = each('/usr/bin', /^php\d+(?:\.\d+)?$/);
  return listed(search, ['php'], [['system', ['/usr/bin/php', ...distro, '/usr/local/bin/php']]]);
}

/** A version manager's folder per version: `v20.11.0` or `20.11.0`, never an alias such as `lts` or `22`. */
const VERSION_FOLDER = /^v?\d+\.\d+\.\d+$/;

/** Where Node may live on this OS (§3.2), with each candidate's source. */
export function nodeRuntimeCandidates(search: RuntimeSearch): Array<Candidate<NodeSource>> {
  const { windows, join, env, each } = finder(search);
  const home = search.home;
  if (windows) {
    const nvm = env('NVM_HOME') ?? join(env('APPDATA') ?? join(home, 'AppData', 'Roaming'), 'nvm');
    const volta = env('VOLTA_HOME') ?? join(env('LOCALAPPDATA') ?? join(home, 'AppData', 'Local'), 'Volta');
    const scoop = join(env('SCOOP') ?? join(home, 'scoop'), 'apps');
    return listed(
      search,
      ['node.exe'],
      [
        ['programFiles', [join(env('ProgramFiles') ?? 'C:\\Program Files', 'nodejs', 'node.exe')]],
        ['nvm', each(nvm, VERSION_FOLDER, 'node.exe')],
        ['volta', each(join(volta, 'tools', 'image', 'node'), VERSION_FOLDER, 'node.exe')],
        ['scoop', each(scoop, /^nodejs/i, 'current', 'node.exe')],
      ],
    );
  }
  const darwin = search.platform === 'darwin';
  const data = env('XDG_DATA_HOME') ?? join(home, '.local', 'share');
  const mise = join(env('MISE_DATA_DIR') ?? join(data, 'mise'), 'installs', 'node');
  const nvm = join(env('NVM_DIR') ?? join(home, '.nvm'), 'versions', 'node');
  // fnm's folder moved between releases: the XDG one, macOS's Application Support, and the old ~/.fnm.
  const fnmDir = env('FNM_DIR');
  const fnm = fnmDir
    ? [fnmDir]
    : [
        join(data, 'fnm'),
        ...(darwin ? [join(home, 'Library', 'Application Support', 'fnm')] : []),
        join(home, '.fnm'),
      ];
  const volta = join(env('VOLTA_HOME') ?? join(home, '.volta'), 'tools', 'image', 'node');
  const kegs = (opt: string) => each(opt, /^node@\d+$/, 'bin', 'node');
  const homebrew = [
    '/opt/homebrew/bin/node',
    '/usr/local/bin/node',
    ...kegs('/opt/homebrew/opt'),
    ...kegs('/usr/local/opt'),
  ];
  return listed(
    search,
    ['node'],
    [
      ['mise', each(mise, VERSION_FOLDER, 'bin', 'node')],
      ['nvm', each(nvm, VERSION_FOLDER, 'bin', 'node')],
      [
        'fnm',
        fnm.flatMap((dir) => each(join(dir, 'node-versions'), VERSION_FOLDER, 'installation', 'bin', 'node')),
      ],
      ['volta', each(volta, VERSION_FOLDER, 'bin', 'node')],
      darwin ? ['homebrew', homebrew] : ['system', ['/usr/local/bin/node', '/usr/bin/node']],
    ],
  );
}

/**
 * The one way discovery runs a candidate: execFile with the version flag `args` (never a shell), at most 5 s, with the
 * child environment (no ELECTRON_* or SUITE_* variables, local sites design §4.9). Its trimmed stdout, or null when it
 * fails.
 */
export function versionOutput(binary: string, args: readonly string[]): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(binary, args, { timeout: 5000, windowsHide: true, env: childEnv() }, (error, stdout) => {
      resolve(error ? null : stdout.trim());
    });
  });
}

export interface RuntimeOf<S extends string> {
  binary: string;
  version: string;
  source: S;
  wrapper: RuntimeWrapper | null;
  usable: boolean;
}

/**
 * The candidates as runtimes. A wrapper is listed without running it (its version would start a container, or pull an
 * image), so its version is ''. Herd's shim is listed as the binary it picks. Anything else is listed with the version
 * `run` reads, and skipped when it reads none; a `.bat` or `.cmd` that isn't Herd's runs only through cmd.exe, so it
 * is skipped too. Each binary once.
 */
export async function runtimesOf<S extends string>(
  candidates: ReadonlyArray<Candidate<S>>,
  search: RuntimeSearch,
  run: (binary: string) => Promise<string | null>,
): Promise<Array<RuntimeOf<S>>> {
  const key = (file: string) => (search.platform === 'win32' ? file.toLowerCase() : file);
  const seen = new Set<string>();
  const classified: Array<{ binary: string; source: S; wrapper: RuntimeWrapper | null }> = [];
  for (const { binary, source } of candidates) {
    const found = classifyScript(binary, search.fs, search.platform);
    if (found.kind === 'script' && /\.(?:bat|cmd)$/i.test(binary)) continue;
    const resolved = found.kind === 'shim' ? found.binary : binary;
    if (seen.has(key(resolved))) continue;
    seen.add(key(resolved));
    classified.push({ binary: resolved, source, wrapper: found.kind === 'wrapper' ? found.wrapper : null });
  }
  const runtimes = await Promise.all(
    classified.map(async ({ binary, source, wrapper }): Promise<RuntimeOf<S> | null> => {
      if (wrapper !== null) return { binary, version: '', source, wrapper, usable: false };
      const version = await run(binary);
      return version === null ? null : { binary, version, source, wrapper: null, usable: true };
    }),
  );
  return runtimes.filter((runtime) => runtime !== null);
}
