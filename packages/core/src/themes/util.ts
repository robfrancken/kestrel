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

/** IO_ERROR for a file the user chose that can't be read; the message names the error code, not the path. */
export function unreadable(error: unknown): SuiteErrorException {
  return suiteError(
    'IO_ERROR',
    `The file could not be read (${(error as NodeJS.ErrnoException).code ?? 'error'})`,
  );
}
