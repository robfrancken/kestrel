import { lstat, mkdir, readdir, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';

import { brand } from '@suite/brand';
import { SHARED_FILE_NAME_PATTERN, suiteError, type CodeSharedScratchpad } from '@suite/contracts';

import { writeAtomically } from '#core/util/atomic-write';

// Shared scratchpads (run-code design §4): `*.php` files in <rootPath>/.<executableName>/code/. Writes never leave the
// Project folder (a symlinked folder pointing outside is refused), are atomic, and never touch git.

const MAX_FILE_BYTES = 1024 * 1024;
const SEGMENTS = [`.${brand.executableName}`, 'code'];

export const sharedFolder = (rootPath: string): string => path.join(rootPath, ...SEGMENTS);

/** Where a shared file lives, as Save to repository reports it. */
export const sharedFilePath = (rootPath: string, fileName: string): string =>
  path.join(sharedFolder(rootPath), fileName);

const errorCode = (error: unknown): string | undefined => (error as NodeJS.ErrnoException | null)?.code;

const inside = (root: string, candidate: string): boolean =>
  candidate === root || candidate.startsWith(root.endsWith(path.sep) ? root : root + path.sep);

const outside = () =>
  suiteError('INVALID_INPUT', 'The shared scratchpads folder points outside the Project folder', {
    hint: `Replace the ${SEGMENTS.join('/')} link in the Project with a real folder.`,
  });

/** The shared folder, created segment by segment, each checked to resolve inside the Project before it is used. */
async function ensureFolder(rootPath: string): Promise<string> {
  const root = await realpath(rootPath);
  let current = rootPath;
  for (const segment of SEGMENTS) {
    current = path.join(current, segment);
    try {
      await mkdir(current);
    } catch (error) {
      if (errorCode(error) !== 'EEXIST')
        throw suiteError(
          'IO_ERROR',
          `The shared scratchpads folder could not be created (${errorCode(error) ?? 'error'})`,
        );
    }
    if (!inside(root, await realpath(current))) throw outside();
  }
  return current;
}

/** Whether `file` doesn't exist (a dangling link included) or resolves inside `folder`. */
async function missingOrInside(folder: string, file: string): Promise<boolean> {
  try {
    return inside(await realpath(folder), await realpath(file));
  } catch (error) {
    return errorCode(error) === 'ENOENT';
  }
}

/** Whether the shared folder exists and resolves inside the Project; listing never follows it elsewhere. */
async function readableFolder(rootPath: string): Promise<string | null> {
  try {
    const [root, folder] = await Promise.all([realpath(rootPath), realpath(sharedFolder(rootPath))]);
    return inside(root, folder) ? folder : null;
  } catch {
    return null;
  }
}

/** The Project's shared scratchpads, by name; files over 1 MiB, links and other non-regular files are skipped. */
export async function listShared(projectId: string, rootPath: string): Promise<CodeSharedScratchpad[]> {
  const folder = await readableFolder(rootPath);
  if (folder === null) return [];
  let names: string[];
  try {
    names = await readdir(folder);
  } catch {
    return [];
  }
  const found: CodeSharedScratchpad[] = [];
  for (const fileName of names
    .filter((name) => SHARED_FILE_NAME_PATTERN.test(name) && !name.includes('..'))
    .sort()) {
    try {
      const file = path.join(folder, fileName);
      const info = await lstat(file);
      if (!info.isFile() || info.size > MAX_FILE_BYTES) continue;
      found.push({
        projectId,
        fileName,
        name: fileName.replace(/\.php$/, ''),
        code: await readFile(file, 'utf8'),
        updatedAt: info.mtime.toISOString(),
      });
    } catch {
      // Gone or unreadable since the listing: skipped.
    }
  }
  return found;
}

/** Whether a shared file of that name exists (as anything). */
export async function sharedExists(rootPath: string, fileName: string): Promise<boolean> {
  try {
    await lstat(sharedFilePath(rootPath, fileName));
    return true;
  } catch {
    return false;
  }
}

/** Writes a shared file atomically (a temp file renamed over it) and returns it as listed. */
export async function writeSharedFile(
  projectId: string,
  rootPath: string,
  fileName: string,
  code: string,
): Promise<{ path: string; file: CodeSharedScratchpad }> {
  if (!SHARED_FILE_NAME_PATTERN.test(fileName) || fileName.includes('..'))
    throw suiteError('INVALID_INPUT', 'Not a shared scratchpad file name');
  const folder = await ensureFolder(rootPath);
  const target = path.join(folder, fileName);
  // writeAtomically writes through a symlinked file: one may only lead to a file in the shared folder.
  if (!(await missingOrInside(folder, target)))
    throw suiteError('INVALID_INPUT', `${fileName} links outside the shared scratchpads folder`);
  await writeAtomically(target, code, { what: 'The shared scratchpad' });
  const info = await lstat(target);
  return {
    path: sharedFilePath(rootPath, fileName),
    file: {
      projectId,
      fileName,
      name: fileName.replace(/\.php$/, ''),
      code,
      updatedAt: info.mtime.toISOString(),
    },
  };
}
