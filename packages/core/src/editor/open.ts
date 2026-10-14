import { spawn as nodeSpawn } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { suiteError } from '@suite/contracts';

import type { AppStore } from '../store/types';
import { editorArgv, editorNotSet, posixProgram, windowsLaunch, type Launch } from './argv';

// app.openInEditor (suite principles §5.3, shell.openInEditor's core side): opens a file in the user's editor command.
// The command runs as argv with shell: false, detached, so the editor outlives the app. Paths relative to a Project,
// or under the server folder (`remoteRoot`) a deploy reported, map onto the Project's folder and never leave it.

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

/** `rest` (slash-separated) inside `root`; INVALID_INPUT when its `..` segments would leave it. */
function inside(root: string, rest: string): string {
  const resolved = path.resolve(root, ...rest.split(/[\\/]+/).filter(Boolean));
  const relative = path.relative(root, resolved);
  if (relative.startsWith('..') || path.isAbsolute(relative)) throw outside();
  return resolved;
}

/** The local file to open: mapped from a Project root or remoteRoot when given; it must exist. */
export function resolveEditorPath(
  input: Omit<OpenInEditorParams, 'line' | 'column'>,
  store: AppStore,
): string {
  const { projectId, remoteRoot } = input;
  let file: string;
  if (projectId === undefined) {
    if (remoteRoot !== undefined) throw suiteError('INVALID_INPUT', 'remoteRoot needs a Project');
    if (!path.isAbsolute(input.path)) throw suiteError('INVALID_INPUT', 'A relative path needs a Project');
    file = path.resolve(input.path);
  } else {
    const project = store.projects.get(projectId);
    if (!project) throw suiteError('NOT_FOUND', `Project ${projectId} not found`);
    const remote = remoteRoot === undefined ? null : remoteRoot.replace(/\/+$/, '');
    if (remote !== null && (input.path === remote || input.path.startsWith(`${remote}/`)))
      file = inside(project.rootPath, input.path.slice(remote.length));
    else if (!path.isAbsolute(input.path)) file = inside(project.rootPath, input.path);
    else file = path.resolve(input.path);
  }
  if (!existsSync(file)) throw suiteError('NOT_FOUND', `There is no file at ${file}`);
  return file;
}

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
          ? suiteError('TOOL_NOT_FOUND', `The editor command ${program} could not be started`, {
              hint: 'Check Settings → General → Editor command, or give the program’s full path.',
            })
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
  const file = resolveEditorPath(params, deps.store);
  const argv = editorArgv(template, { path: file, line: params.line ?? 1, column: params.column ?? 1 });
  const [program = '', ...args] = argv;
  const platform = deps.platform ?? process.platform;
  const lookup = { env: deps.env ?? process.env, exists: deps.exists ?? isFile };
  const launch =
    platform === 'win32'
      ? windowsLaunch(argv, lookup)
      : {
          command: posixProgram(program, platform, { ...lookup, home: deps.home ?? os.homedir() }),
          args,
          verbatim: false,
        };
  await start(launch, program, deps.spawn ?? nodeSpawn);
}
