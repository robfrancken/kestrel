import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { chmod, lstat, open, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';

import { suiteError, SuiteErrorException } from '@suite/contracts';

const errorCode = (error: unknown): string | undefined => (error as NodeJS.ErrnoException | null)?.code;

/**
 * The file a write lands in, and the mode to keep (an existing regular file's). With `followLinks`, a symlink's target,
 * so the link stays a link; otherwise the path itself, so the new file replaces a link there.
 */
async function writeTarget(
  file: string,
  followLinks: boolean,
): Promise<{ real: string; mode: number | undefined }> {
  try {
    const real = followLinks ? await realpath(file) : file;
    const info = followLinks ? await stat(real) : await lstat(real);
    // Permission bits only: a setuid or setgid bit never carries over to the new file.
    return { real, mode: info.isFile() ? info.mode & 0o777 : undefined };
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return { real: file, mode: undefined };
    throw error;
  }
}

/**
 * Throws unless the existing file may be written. Opening it for writing (never truncating; without blocking, in case
 * it became a FIFO) asks the OS itself, so Windows ACLs and the read-only attribute count, which access(W_OK) misses
 * there; Windows reports both as EPERM, which is the same refusal as EACCES.
 */
async function assertWritable(file: string): Promise<void> {
  try {
    await (await open(file, constants.O_WRONLY | (constants.O_NONBLOCK ?? 0))).close();
  } catch (error) {
    if (errorCode(error) === 'EPERM') throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
    throw error;
  }
}

/**
 * Writes to a temporary file next to the file, gives it the existing file's mode (or `mode` for a new file), then
 * renames it over: readers see the old or the new file, never half. A read-only file isn't replaced. The temp file is
 * removed on failure. Throws IO_ERROR "<what> could not be written (<errno>)" with `data.code`, or what `beforeRename`
 * threw: it runs once the temp file is written, so a caller can check again that the folder is still the one it
 * checked, or (a stream's) that what it streamed ended well.
 *
 * A symlink at `file` is replaced, unless `followLinks`: then its target is written and the link stays. Only writes
 * to a path the user chose ask for that (SQL files, exports); a file that came from a repo, such as project.json,
 * could link into another project.
 */
export async function writeAtomically(
  file: string,
  data: string | Uint8Array | AsyncIterable<Uint8Array>,
  options: {
    what?: string;
    mode?: number;
    /** false: the new file gets `mode` even when the file it replaces had another (WP 5.20's sync files). */
    keepMode?: boolean;
    followLinks?: boolean;
    beforeRename?: () => Promise<void>;
  } = {},
): Promise<void> {
  let temp: string | null = null;
  try {
    const target = await writeTarget(file, options.followLinks === true);
    // The rename needs only the folder's write access: a read-only file would be replaced without a word.
    if (target.mode !== undefined) await assertWritable(target.real);
    const kept = options.keepMode === false ? undefined : target.mode;
    const mode = kept ?? options.mode;
    temp = `${target.real}.${randomBytes(6).toString('hex')}.tmp`;
    await writeFile(temp, data, mode === undefined ? { flag: 'wx' } : { flag: 'wx', mode });
    // writeFile's mode passes through the umask, which only takes bits away (a 0600 file stays 0600); the existing
    // file's mode is copied exactly.
    if (kept !== undefined) await chmod(temp, kept);
    await options.beforeRename?.();
    await rename(temp, target.real);
  } catch (error) {
    if (temp !== null) await rm(temp, { force: true });
    if (error instanceof SuiteErrorException) throw error;
    const code = errorCode(error) ?? 'error';
    throw suiteError('IO_ERROR', `${options.what ?? 'The file'} could not be written (${code})`, {
      data: { code },
    });
  }
}
