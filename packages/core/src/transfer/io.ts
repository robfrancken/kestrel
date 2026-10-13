import { randomBytes } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { rename, stat, unlink } from 'node:fs/promises';
import path from 'node:path';

import { suiteError, isSuiteError, type SuiteErrorException } from '@suite/contracts';

// File helpers shared by the transfer jobs: IO_ERROR mapping, and output written to a temporary file that is renamed
// into place on success and removed on cancel or error (WP 2.5 item 2).

/** An IO_ERROR for a failed file operation; the message names the file, never its contents. */
export function ioError(error: unknown, what: string): SuiteErrorException {
  if (isSuiteError(error)) return error as SuiteErrorException;
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return suiteError('IO_ERROR', `${what} failed${code ? ` (${code})` : ''}`);
}

/** Throws IO_ERROR unless `dir` is an existing folder. */
export async function requireFolder(dir: string): Promise<void> {
  const info = await stat(dir).catch((error: unknown) => {
    throw ioError(error, `Opening the folder ${dir}`);
  });
  if (!info.isDirectory()) throw suiteError('IO_ERROR', `${dir} is not a folder`);
}

export interface TempFileWriter {
  readonly tempPath: string;
  /** Resolves when the text is accepted (backpressure). */
  write(text: string): Promise<void>;
  /** Closes the file and renames it to the target. */
  commit(): Promise<void>;
  /** Closes and removes the temporary file. Safe to call more than once, and after commit. */
  abort(): Promise<void>;
}

/** Removes `file`, ignoring a file that is already gone. */
export async function removeQuietly(file: string): Promise<void> {
  await unlink(file).catch(() => undefined);
}

export async function createTempFileWriter(target: string): Promise<TempFileWriter> {
  const dir = path.dirname(target);
  await requireFolder(dir);
  const tempPath = path.join(dir, `.${path.basename(target)}.${randomBytes(6).toString('hex')}.part`);
  const stream = createWriteStream(tempPath, { flags: 'wx' });
  let failure: unknown = null;
  stream.on('error', (error) => (failure = error));
  await new Promise<void>((resolve, reject) => {
    stream.once('open', () => resolve());
    stream.once('error', (error) => reject(ioError(error, `Creating ${target}`)));
  });
  let state: 'open' | 'committed' | 'aborted' = 'open';
  const closed = (): Promise<void> =>
    new Promise((resolve) => {
      if (stream.closed) resolve();
      else stream.once('close', () => resolve());
    });

  return {
    tempPath,
    async write(text) {
      if (failure) throw ioError(failure, `Writing ${target}`);
      if (text.length === 0) return;
      if (!stream.write(text)) {
        await new Promise<void>((resolve, reject) => {
          const onError = (error: unknown) => reject(ioError(error, `Writing ${target}`));
          stream.once('error', onError);
          stream.once('drain', () => {
            stream.off('error', onError);
            resolve();
          });
        });
      }
    },
    async commit() {
      if (state !== 'open') throw suiteError('INTERNAL', 'The export file is already closed');
      await new Promise<void>((resolve, reject) => {
        stream.end((error?: Error | null) =>
          error ? reject(ioError(error, `Writing ${target}`)) : resolve(),
        );
      });
      await closed();
      if (failure) throw ioError(failure, `Writing ${target}`);
      await rename(tempPath, target).catch((error: unknown) => {
        throw ioError(error, `Saving ${target}`);
      });
      state = 'committed';
    },
    async abort() {
      if (state === 'committed') return;
      state = 'aborted';
      stream.destroy();
      await closed();
      await removeQuietly(tempPath);
    },
  };
}
