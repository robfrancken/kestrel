import { mkdir, realpath } from 'node:fs/promises';
import path from 'node:path';

// Folders and files a repository ships (the project file, the shared scratchpads) are used only where they resolve
// inside the Project folder: a link there could lead into another project, or anywhere.

const errorCode = (error: unknown): string | undefined => (error as NodeJS.ErrnoException | null)?.code;

const inside = (root: string, candidate: string): boolean =>
  candidate === root || candidate.startsWith(root.endsWith(path.sep) ? root : root + path.sep);

/** Where `target` (under `rootPath`) really is: inside the Project folder, missing, or somewhere else. */
export type Resolved = { state: 'inside'; real: string } | { state: 'missing' } | { state: 'outside' };

/** Resolves `target` and the Project folder; errors other than a missing path are thrown. */
export async function resolveInside(rootPath: string, target: string): Promise<Resolved> {
  const root = await realpath(rootPath);
  let real: string;
  try {
    real = await realpath(target);
  } catch (error) {
    if (errorCode(error) === 'ENOENT' || errorCode(error) === 'ENOTDIR') return { state: 'missing' };
    throw error;
  }
  return inside(root, real) ? { state: 'inside', real } : { state: 'outside' };
}

/**
 * The folder `segments` under `rootPath`, created segment by segment, each checked to resolve inside the Project
 * folder before it is used. Throws `errors.create(errno)` when one can't be created and `errors.outside()` when one
 * leads elsewhere.
 */
export async function ensureFolderInside(
  rootPath: string,
  segments: readonly string[],
  errors: { create(code: string): Error; outside(): Error },
): Promise<string> {
  const root = await realpath(rootPath);
  let current = rootPath;
  for (const segment of segments) {
    current = path.join(current, segment);
    try {
      await mkdir(current);
    } catch (error) {
      if (errorCode(error) !== 'EEXIST') throw errors.create(errorCode(error) ?? 'error');
    }
    if (!inside(root, await realpath(current))) throw errors.outside();
  }
  return current;
}
