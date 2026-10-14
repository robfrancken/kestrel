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
