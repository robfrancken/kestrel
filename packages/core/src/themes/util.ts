import { constants } from 'node:fs';
import { open } from 'node:fs/promises';

import { suiteError, type SuiteErrorException, type ThemeInvalidReason } from '@suite/contracts';

// Small helpers the theme readers share.

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** THEME_INVALID with its data (contracts: ThemeInvalidData). */
export function themeInvalid(
  reason: ThemeInvalidReason,
  message: string,
  line?: number,
): SuiteErrorException {
  return suiteError('THEME_INVALID', message, { data: line === undefined ? { reason } : { reason, line } });
}

/** A file-system error's code (ENOENT, EACCES…), if it has one. */
export const errnoCode = (error: unknown): string | undefined =>
  (error as NodeJS.ErrnoException | null)?.code;

/** IO_ERROR for a file the user chose that can't be read; the message names the error code, not the path. */
export function unreadable(error: unknown): SuiteErrorException {
  return suiteError('IO_ERROR', `The file could not be read (${errnoCode(error) ?? 'error'})`);
}

/**
 * Reads a regular file of at most `max` bytes. Opened without blocking (a FIFO would wait for a writer) and checked
 * on the open handle, so a device, FIFO or folder is refused unread and a file that grows is cut off at `max` + 1.
 * Throws the file system's error (ENOENT, EACCES…) when it can't be opened.
 */
export async function readRegularFile(
  file: string,
  max: number,
): Promise<{ ok: true; text: string } | { ok: false; reason: 'notAFile' | 'tooLarge' }> {
  const handle = await open(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  try {
    const info = await handle.stat();
    if (!info.isFile()) return { ok: false, reason: 'notAFile' };
    if (info.size > max) return { ok: false, reason: 'tooLarge' };
    const buffer = Buffer.alloc(max + 1);
    let total = 0;
    for (;;) {
      const { bytesRead } = await handle.read(buffer, total, buffer.length - total, total);
      if (bytesRead === 0) break;
      total += bytesRead;
      if (total > max) return { ok: false, reason: 'tooLarge' };
    }
    return { ok: true, text: buffer.toString('utf8', 0, total) };
  } finally {
    await handle.close();
  }
}
