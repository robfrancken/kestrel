import { isSuiteError, SUITE_ERROR_CODES, type SuiteError } from '@suite/contracts';

import type { FeatureContext } from '#app/shell/types';
import { formatDateTime } from './dates';

// What to do about an error (UI clarity audit, third pass). The core's message says what happened; its hint, when it
// gives one, knows the exact fix. Without a hint, the shell's catalog words a next step per code
// (shell.error.next.<code>), and a few codes name a value from their data (shell.error.named.<code>). Only fields
// the contracts define and that never hold a secret are named: a host, a time.

type I18n = Pick<FeatureContext['i18n'], 't'>;

const KNOWN: ReadonlySet<string> = new Set(SUITE_ERROR_CODES);

/** The values a code's named step needs, read from its data; null when one is missing, for the generic step. */
const NAMED: Partial<Record<string, (data: Record<string, unknown>) => Record<string, string> | null>> = {
  ACCOUNT_REQUIRED: ({ host }) => (typeof host === 'string' && host !== '' ? { host } : null),
  RATE_LIMITED: ({ resetAt }) =>
    typeof resetAt === 'string' && Number.isFinite(Date.parse(resetAt)) ? { time: formatDateTime(resetAt) } : null,
};

/**
 * What the user can do about `error`: the core's hint, else the step for its code, else the generic step. A refusal
 * the core classified (a `reason` in its data) gets none: its message already says it precisely, and a step for the
 * whole code could mislead ("Check the values you entered" for a tool that isn't installed).
 */
export function nextStep(error: SuiteError, i18n: I18n): string | null {
  if (error.hint) return error.hint;
  if (typeof error.data?.['reason'] === 'string') return null;
  if (!KNOWN.has(error.code)) return i18n.t('shell.error.next.unknown');
  const values = NAMED[error.code]?.(error.data ?? {});
  return values ? i18n.t(`shell.error.named.${error.code}`, values) : i18n.t(`shell.error.next.${error.code}`);
}

/** One line for a toast: what happened, then what to do. An Error that isn't a SuiteError keeps its message alone. */
export function errorText(error: SuiteError | Error, i18n: I18n): string {
  const step = isSuiteError(error) ? nextStep(error, i18n) : null;
  return step ? `${error.message} ${step}` : error.message;
}
