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

/** Writes to a temporary file next to `file`, then renames it over: readers see the old or the new file, never half. */
async function writeAtomically(file: string, text: string): Promise<void> {
  const temp = `${file}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    await writeFile(temp, text, 'utf8');
    await rename(temp, file);
  } catch (error) {
    await rm(temp, { force: true });
    throw suiteError('IO_ERROR', `The project file could not be written (${errorCode(error) ?? 'error'})`);
  }
}

/**
 * Writes `name` (when given) and `environments` into the project file, creating it and its folder if needed. Keys
 * the core doesn't own keep their place and value. An invalid file is never overwritten (PROJECT_FILE_INVALID).
 */
export async function writeProjectFile(
  rootPath: string,
  next: { name?: string; environments: ProjectEnvironment[] },
): Promise<ProjectFile> {
  const current = await readProjectFile(rootPath);
  if (current.state === 'invalid') {
    throw suiteError('PROJECT_FILE_INVALID', current.message, { data: { line: current.line } });
  }
  const base: Record<string, unknown> = current.state === 'ok' ? current.file : { version: 1 };
  const updated: Record<string, unknown> = { ...base };
  if (next.name !== undefined) updated['name'] = next.name;
  updated['environments'] = next.environments;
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
