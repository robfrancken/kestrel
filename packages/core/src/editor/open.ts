import { spawn as nodeSpawn } from 'node:child_process';
import { statSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { suiteError } from '@suite/contracts';

import { inMagicFolder, looseName, pathOf, remoteLocation } from '../files/paths';
import type { ApproveProgram } from '../programs/approve';
import type { AppStore } from '../store/types';
import { resolveInside } from '../util/inside-root';
import { hasSeparator, isAbsoluteProgram } from '../util/which';
import { editorArgv, editorNotSet, posixProgram, windowsLaunch, type Launch } from './argv';

// app.openInEditor (suite principles §5.3, shell.openInEditor's core side): opens a file in the user's editor command.
// The command runs as argv with shell: false, detached, so the editor outlives the app. Paths relative to a Project,
// or under the server folder (`remoteRoot`) a deploy reported, map onto the Project's folder and never leave it. The
// paths come from user code and the servers it runs against, so they are hostile: network and device paths are refused
// before any file-system call, a Project's paths must really (links resolved) be inside its folder, and only a regular
// file opens, or the Project's own folder. ROB-121: the editor command is a program the user configured, so it starts
// only once they approved that program with that command template in main's "Run a program?" box.

export type SpawnLike = (
  command: string,
  args: string[],
  options: { detached: boolean; stdio: 'ignore'; shell: false; windowsVerbatimArguments: boolean },
) => {
  once(event: 'spawn' | 'error', listener: (error?: NodeJS.ErrnoException) => void): unknown;
  unref(): void;
};

export interface OpenInEditorParams {
  path: string;
  line?: number;
  column?: number;
  projectId?: string;
  remoteRoot?: string;
}

export interface EditorDeps {
  store: AppStore;
  /** Asks main's "Run a program?" box, on the asking window. */
  approve: ApproveProgram;
  /** Test seams. */
  spawn?: SpawnLike;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  home?: string;
  /** Whether a launcher file exists (program lookup only). */
  exists?: (file: string) => boolean;
}

const isFile = (file: string): boolean => {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
};

const outside = () => suiteError('INVALID_INPUT', 'The path leaves the Project folder');

/**
 * Paths whose lookup alone reaches the network or a device: UNC (`\\server\share`, `//server/share`), Win32 device and
 * long paths (`\\?\`, `\\.\`) and NT object paths (`\??\`), with either slash, on every platform.
 */
const NETWORK = /^[\\/]{2}|^[\\/]\?\?[\\/]/;

/** macOS's network folders, as folder names: all of /net and /Network, also on the data volume. */
const DARWIN_NETWORK_FOLDERS = ['net', 'network'];
const DATA_VOLUME = ['system', 'volumes', 'data'];

/**
 * Whether a resolved macOS path is /net or /Network or inside one, in any spelling APFS folds to them (`looseName`).
 * Wider than `remoteLocation`, which knows only the automounter's /net/<host> and /Network/Servers/<host>: directory
 * services can mount more of /Network (/Network/Library, /Network/Users, /Network/Applications) over NFS.
 */
function inDarwinNetworkFolder(resolved: string): boolean {
  const names = resolved.split('/').slice(1).map(looseName);
  const start = DATA_VOLUME.every((name, index) => names[index] === name) ? DATA_VOLUME.length : 0;
  return DARWIN_NETWORK_FOLDERS.includes(names[start] ?? '');
}

/**
 * The NETWORK forms on every platform, and on this one an absolute path the grants refuse too (ROB-138): one in the
 * automounter's folders, in any spelling APFS folds to them (files/paths.ts `remoteLocation`), or in /proc or /.vol
 * (`inMagicFolder`), and on macOS anything in /net or /Network (`inDarwinNetworkFolder`). NETWORK stays on its own
 * (#115's review): `remoteLocation` judges a path as one platform's `path.resolve` leaves it, so it reads the UNC,
 * `\\?\` and `\??\` forms as local on macOS and Linux, and a drive's `\\?\C:\` and `\??\` as local on Windows. A
 * relative path is left alone: it only ever joins a Project's folder, and resolving it against the core's working
 * folder could make `net/…` read as `/net/…`.
 */
function isNetworkPath(file: string, platform: NodeJS.Platform): boolean {
  if (NETWORK.test(file)) return true;
  const paths = pathOf(platform);
  if (!paths.isAbsolute(file)) return false;
  const resolved = paths.resolve(file);
  return (
    remoteLocation(resolved, platform) !== null ||
    inMagicFolder(resolved, platform) ||
    (platform === 'darwin' && inDarwinNetworkFolder(resolved))
  );
}

/** `file` (absolute); INVALID_INPUT when it lies outside `root` by its path alone. */
function within(root: string, file: string): string {
  const relative = path.relative(root, file);
  if (relative.startsWith('..') || path.isAbsolute(relative)) throw outside();
  return file;
}

/** `rest` (slash-separated) inside `root`; INVALID_INPUT when its `..` segments would leave it. */
const inside = (root: string, rest: string): string =>
  within(root, path.resolve(root, ...rest.split(/[\\/]+/).filter(Boolean)));

/**
 * The local file to open: mapped from a Project root or remoteRoot when given, and then really inside the Project's
 * folder; it must be a regular file (or the Project's own folder).
 */
export async function resolveEditorPath(
  input: Omit<OpenInEditorParams, 'line' | 'column'>,
  store: AppStore,
  platform: NodeJS.Platform,
): Promise<string> {
  const { projectId, remoteRoot } = input;
  if (isNetworkPath(input.path, platform))
    throw suiteError('INVALID_INPUT', `${input.path} is a network or device path`);
  let file: string;
  let root: string | null = null;
  if (projectId === undefined) {
    if (remoteRoot !== undefined) throw suiteError('INVALID_INPUT', 'remoteRoot needs a Project');
    if (!path.isAbsolute(input.path)) throw suiteError('INVALID_INPUT', 'A relative path needs a Project');
    file = path.resolve(input.path);
  } else {
    const project = store.projects.get(projectId);
    if (!project) throw suiteError('NOT_FOUND', `Project ${projectId} not found`);
    root = project.rootPath;
    const remote = remoteRoot === undefined ? null : remoteRoot.replace(/\/+$/, '');
    if (remote !== null && (input.path === remote || input.path.startsWith(`${remote}/`)))
      file = inside(root, input.path.slice(remote.length));
    else if (!path.isAbsolute(input.path)) file = inside(root, input.path);
    else file = within(root, path.resolve(input.path));
  }
  const notFound = () => suiteError('NOT_FOUND', `There is no file at ${file}`);
  let real = file;
  if (root !== null) {
    const resolved = await resolveInside(root, file).catch(() => ({ state: 'missing' as const }));
    if (resolved.state === 'missing') throw notFound();
    if (resolved.state === 'outside') throw outside();
    real = resolved.real;
  }
  const info = await stat(real).catch(() => null);
  if (!info) throw notFound();
  const projectFolder = root !== null && info.isDirectory() && path.relative(root, file) === '';
  if (!info.isFile() && !projectFolder) throw suiteError('INVALID_INPUT', `${file} is not a file`);
  return file;
}

const notStarted = (program: string) =>
  suiteError('TOOL_NOT_FOUND', `The editor command ${program} could not be started`, {
    hint: 'Check Settings → General → Editor command, or give the program’s full path.',
  });

/** Starts the editor and resolves once it has started; TOOL_NOT_FOUND names a program that can't be run. */
function start(launch: Launch, program: string, spawn: SpawnLike): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(launch.command, launch.args, {
      detached: true,
      stdio: 'ignore',
      shell: false,
      windowsVerbatimArguments: launch.verbatim,
    });
    child.once('error', (error) => {
      const code = error?.code;
      reject(
        code === 'ENOENT' || code === 'EACCES'
          ? notStarted(program)
          : suiteError('TOOL_FAILED', `The editor command ${program} failed to start (${code ?? 'error'})`),
      );
    });
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
}

export async function openInEditor(params: OpenInEditorParams, deps: EditorDeps): Promise<void> {
  const template = deps.store.settings.get()['shell.editorCommand'];
  if (template.trim() === '') throw editorNotSet();
  const platform = deps.platform ?? process.platform;
  const file = await resolveEditorPath(params, deps.store, platform);
  const argv = editorArgv(template, { path: file, line: params.line ?? 1, column: params.column ?? 1 });
  const [program = '', ...args] = argv;
  // A program named by a path must be absolute (on Windows a drive path): looking up any other, a UNC or device path
  // above all, would reach the network before the box, and an imported settings file can set the command.
  if (hasSeparator(program, platform) && !isAbsoluteProgram(program, platform)) throw notStarted(program);
  const lookup = { env: deps.env ?? process.env, exists: deps.exists ?? isFile };
  let launch: Launch;
  if (platform === 'win32') launch = windowsLaunch(argv, lookup);
  else {
    const command = posixProgram(program, platform, { ...lookup, home: deps.home ?? os.homedir() });
    launch = { command, args, verbatim: false, program: command };
  }
  // What is approved is a path: a program found nowhere would only fail to start, so it is refused before asking.
  if (!isAbsoluteProgram(launch.program, platform)) throw notStarted(program);
  await deps.approve({ use: 'editor', name: '', program: launch.program, args: [template] });
  await start(launch, program, deps.spawn ?? nodeSpawn);
}
