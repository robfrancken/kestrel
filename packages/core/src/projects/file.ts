import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { brand } from '@suite/brand';
import { ProjectFileSchema, suiteError, type ProjectEnvironment, type ProjectFile } from '@suite/contracts';

import { jsonErrorOffset } from '../util/json-error';

// Suite integration design §3.2: the committed project file at <rootPath>/.<executableName>/project.json. The core
// owns version, name and environments; every other key belongs to an applet and is kept as it is, in its place.

export function projectFilePath(rootPath: string): string {
  return path.join(rootPath, `.${brand.executableName}`, 'project.json');
}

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

export async function readProjectFile(rootPath: string): Promise<ReadResult> {
  let text: string;
  try {
    text = await readFile(projectFilePath(rootPath), 'utf8');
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

/**
 * Writes to a temporary file next to `file`, then renames it over: readers see the old or the new file, never half.
 * `what` names the file in the IO_ERROR message.
 */
export async function writeAtomically(file: string, text: string, what = 'The project file'): Promise<void> {
  const temp = `${file}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    await writeFile(temp, text, 'utf8');
    await rename(temp, file);
  } catch (error) {
    await rm(temp, { force: true });
    throw suiteError('IO_ERROR', `${what} could not be written (${errorCode(error) ?? 'error'})`);
  }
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
  const file = projectFilePath(rootPath);
  try {
    await mkdir(path.dirname(file), { recursive: true });
  } catch (error) {
    throw suiteError('IO_ERROR', `The project folder could not be created (${errorCode(error) ?? 'error'})`);
  }
  await writeAtomically(file, `${JSON.stringify(updated, null, 2)}\n`);
  return updated as ProjectFile;
}

/** The current file to build on; an invalid one is never overwritten (PROJECT_FILE_INVALID). */
async function current(rootPath: string): Promise<Record<string, unknown> | null> {
  const read = await readProjectFile(rootPath);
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
