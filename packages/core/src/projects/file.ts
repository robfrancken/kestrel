import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { brand } from '@suite/brand';
import {
  ProjectFileSchema,
  suiteError,
  type Project,
  type ProjectEnvironment,
  type ProjectFile,
} from '@suite/contracts';

import type { AppStore } from '../store/types';
import { writeAtomically } from '../util/atomic-write';
import { ensureFolderInside, resolveInside } from '../util/inside-root';
import { jsonErrorOffset } from '../util/json-error';

// Suite integration design §3.2: the committed project file at <rootPath>/.<executableName>/project.json. The core
// owns version, name and environments; every other key belongs to an applet and is kept as it is, in its place. A
// repository may ship the folder or the file as a link: it is read and written only where it resolves inside the
// Project folder, never in another project's (ROB-90).

const FOLDER = `.${brand.executableName}`;

export function projectFilePath(rootPath: string): string {
  return path.join(rootPath, FOLDER, 'project.json');
}

const OUTSIDE = 'The project file points outside the Project folder';

export type ReadResult =
  | { state: 'absent' }
  | { state: 'ok'; file: ProjectFile }
  | { state: 'invalid'; message: string; line: number | null };

const errorCode = (error: unknown): string | undefined => (error as NodeJS.ErrnoException | null)?.code;

/** The 1-based line of a JSON.parse error: V8 names it, else the scanner finds where the text goes wrong. */
function syntaxErrorLine(error: Error, text: string): number | null {
  const named = /\(line (\d+) column \d+\)/.exec(error.message);
  if (named) return Number(named[1]);
  const offset = jsonErrorOffset(text);
  return offset === null ? null : text.slice(0, offset).split('\n').length;
}

/** Parses project-file text; the message never quotes the file's values. */
function parse(raw: string): ReadResult {
  const text = raw.replace(/^\uFEFF/, '');
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    const line = syntaxErrorLine(error as Error, text);
    return { state: 'invalid', message: 'The project file is not valid JSON', line };
  }
  const result = ProjectFileSchema.safeParse(value);
  // The parsed value, not zod's output: zod puts the keys it knows first, and the file's key order is kept.
  if (result.success) return { state: 'ok', file: value as ProjectFile };
  const issue = result.error.issues[0];
  const where = issue === undefined || issue.path.length === 0 ? 'the file' : issue.path.join('.');
  return { state: 'invalid', message: `${where}: ${issue?.message ?? 'invalid'}`, line: null };
}

/** The project file, or `outside` when it (or its folder) links out of the Project folder: never read there. */
async function readInside(rootPath: string): Promise<ReadResult | { state: 'outside' }> {
  let text: string;
  try {
    const file = await resolveInside(rootPath, projectFilePath(rootPath));
    if (file.state !== 'inside') return file.state === 'missing' ? { state: 'absent' } : file;
    text = await readFile(file.real, 'utf8');
  } catch (error) {
    if (errorCode(error) === 'ENOENT' || errorCode(error) === 'ENOTDIR') return { state: 'absent' };
    return {
      state: 'invalid',
      message: `The project file could not be read (${errorCode(error) ?? 'error'})`,
      line: null,
    };
  }
  return parse(text);
}

export async function readProjectFile(rootPath: string): Promise<ReadResult> {
  const read = await readInside(rootPath);
  return read.state === 'outside' ? { state: 'invalid', message: OUTSIDE, line: null } : read;
}

/**
 * An applet's key in the project file as the core sees it now (unparsed; the applet checks it against its schema): the
 * file in the Project folder, or the last valid copy the core keeps while the file is invalid or the folder is gone.
 * Undefined when the file has no such key, or there is no file.
 */
export async function projectSection(
  store: Pick<AppStore, 'projects'>,
  project: Pick<Project, 'id' | 'rootPath' | 'missing'>,
  key: string,
): Promise<unknown> {
  const file = project.missing ? null : await readProjectFile(project.rootPath);
  const source =
    file?.state === 'ok'
      ? file.file
      : file === null || file.state === 'invalid'
        ? (store.projects.get(project.id)?.data.lastGoodFile ?? null)
        : null;
  return (source as Record<string, unknown> | null)?.[key];
}

/** Validates `updated` as a project file and writes it atomically, creating its folder. */
async function writeValidated(rootPath: string, updated: Record<string, unknown>): Promise<ProjectFile> {
  const checked = ProjectFileSchema.safeParse(updated);
  if (!checked.success) {
    const issue = checked.error.issues[0];
    throw suiteError(
      'PROJECT_FILE_INVALID',
      `${issue?.path.join('.') ?? 'the file'}: ${issue?.message ?? 'invalid'}`,
    );
  }
  // A link at project.json itself is replaced by the file (writeAtomically doesn't follow it).
  const folder = await ensureFolderInside(rootPath, [FOLDER], {
    create: (code) => suiteError('IO_ERROR', `The project folder could not be created (${code})`),
    outside: () =>
      suiteError('PROJECT_FILE_INVALID', OUTSIDE, {
        hint: `Replace the ${FOLDER} link in the Project with a real folder.`,
      }),
  });
  await writeAtomically(path.join(folder, 'project.json'), `${JSON.stringify(updated, null, 2)}\n`, {
    what: 'The project file',
  });
  return updated as ProjectFile;
}

/**
 * The current file to build on; an invalid one is never overwritten (PROJECT_FILE_INVALID). One that links out of the
 * Project folder is nothing to build on: the write replaces the link, or refuses a linked folder (writeValidated).
 */
async function current(rootPath: string): Promise<Record<string, unknown> | null> {
  const read = await readInside(rootPath);
  if (read.state === 'outside') return null;
  if (read.state === 'invalid')
    throw suiteError('PROJECT_FILE_INVALID', read.message, { data: { line: read.line } });
  return read.state === 'ok' ? read.file : null;
}

/**
 * Writes `name` (when given) and `environments` into the project file, creating it and its folder if needed. Keys
 * the core doesn't own keep their place and value. An invalid file is never overwritten (PROJECT_FILE_INVALID).
 */
export async function writeProjectFile(
  rootPath: string,
  next: { name?: string; environments: ProjectEnvironment[] },
): Promise<ProjectFile> {
  const updated: Record<string, unknown> = { ...((await current(rootPath)) ?? { version: 1 }) };
  if (next.name !== undefined) updated['name'] = next.name;
  updated['environments'] = next.environments;
  return writeValidated(rootPath, updated);
}

/** The keys the core owns; an applet's section is any other top-level key. */
const CORE_KEYS = new Set(['version', 'name', 'environments']);

/**
 * Writes one applet's section (its top-level key) of an existing project file; `value` undefined removes the key.
 * Every other key keeps its place and value. No file → INVALID_INPUT; an invalid one → PROJECT_FILE_INVALID.
 */
export async function writeProjectFileSection(
  rootPath: string,
  applet: string,
  value: unknown,
): Promise<ProjectFile> {
  if (CORE_KEYS.has(applet)) throw suiteError('INTERNAL', `"${applet}" is not an applet section`);
  const base = await current(rootPath);
  if (base === null)
    throw suiteError('INVALID_INPUT', 'The Project has no project file', {
      hint: 'Save the Project to the repository first.',
    });
  const updated: Record<string, unknown> = { ...base };
  if (value === undefined) delete updated[applet];
  else updated[applet] = value;
  return writeValidated(rootPath, updated);
}
