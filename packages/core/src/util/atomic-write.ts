import { randomBytes } from 'node:crypto';
import { chmod, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';

import { suiteError } from '@suite/contracts';

const errorCode = (error: unknown): string | undefined => (error as NodeJS.ErrnoException | null)?.code;

/** The file a write lands in: a symlink's target (so the link stays a link), or the path itself for a new file. */
async function realTarget(file: string): Promise<{ real: string; mode: number | undefined }> {
  try {
    const real = await realpath(file);
    return { real, mode: (await stat(real)).mode & 0o7777 };
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return { real: file, mode: undefined };
    throw error;
  }
}

/**
 * Writes to a temporary file next to the real file (a symlink is followed, so the link stays a link), gives it the
 * existing file's mode (or `mode` for a new file), then renames it over: readers see the old or the new file, never
 * half. The temp file is removed on failure. Throws IO_ERROR "<what> could not be written (<errno>)" with `data.code`.
 */
export async function writeAtomically(
  file: string,
  data: string | Uint8Array,
  options: { what?: string; mode?: number } = {},
): Promise<void> {
  let temp: string | null = null;
  try {
    const target = await realTarget(file);
    const mode = target.mode ?? options.mode;
    temp = `${target.real}.${randomBytes(6).toString('hex')}.tmp`;
    await writeFile(temp, data, mode === undefined ? { flag: 'wx' } : { flag: 'wx', mode });
    // writeFile's mode passes through the umask; the existing file's mode is copied exactly.
    if (target.mode !== undefined) await chmod(temp, target.mode);
    await rename(temp, target.real);
  } catch (error) {
    if (temp !== null) await rm(temp, { force: true });
    const code = errorCode(error) ?? 'error';
    throw suiteError('IO_ERROR', `${options.what ?? 'The file'} could not be written (${code})`, {
      data: { code },
    });
  }
}
