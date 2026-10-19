import path from 'node:path';

import { SQL_FILE_MAX_BYTES, suiteError, type SqlFileInvalidData } from '@suite/contracts';

// Database 1.x §6.2: sqlFiles.* errors use existing codes. They name the file and the errno, never its content (§6.4).

/** SQL_FILE_MAX_BYTES in MB, for messages. */
export const MAX_MB = SQL_FILE_MAX_BYTES / 1024 / 1024;

export const errnoCode = (error: unknown): string | undefined =>
  (error as NodeJS.ErrnoException | null)?.code;

/** INVALID_INPUT with `data.reason` (contracts: SqlFileInvalidData). */
export function invalidFile(reason: SqlFileInvalidData['reason'], message: string, hint?: string) {
  const data = { reason } satisfies SqlFileInvalidData;
  return suiteError('INVALID_INPUT', message, hint === undefined ? { data } : { data, hint });
}

/** IO_ERROR EAGAIN: what is at the file's path isn't what the checks saw (a link swapped in since). Nothing is read. */
export const changedFile = (name: string) =>
  suiteError('IO_ERROR', `${name} changed while it was opened (EAGAIN)`, {
    data: { code: 'EAGAIN' },
    hint: 'Open it again.',
  });

/** NOT_FOUND for a missing file, IO_ERROR with `data.code` for any other file-system error. */
export function fileError(error: unknown, file: string, doing: 'read' | 'written' | 'opened') {
  const code = errnoCode(error) ?? 'error';
  const name = path.basename(file);
  if (code === 'ENOENT' || code === 'ENOTDIR') return suiteError('NOT_FOUND', `${name} is no longer on disk`);
  return suiteError('IO_ERROR', `${name} could not be ${doing} (${code})`, { data: { code } });
}
