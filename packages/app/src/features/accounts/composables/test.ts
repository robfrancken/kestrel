import { toSuiteError, type SuiteError } from '@suite/contracts';

import type { CoreClient } from '#app/shell/types';
import { formatTime } from './labels';

// Settings → Accounts' Test (review design §3.6): who the host says the account is and the requests left this hour,
// or why it failed. A host without rate-limit headers (many self-managed GitLab hosts) reports none left: then the
// line says who the account is only (review Phase 3 plan §3.3.3).

export type TestOutcome =
  { ok: true; login: string; remaining: number; resetAt: string } | { ok: false; error: SuiteError };

export async function testAccount(core: CoreClient, accountId: string): Promise<TestOutcome> {
  try {
    const result = await core.accounts.test({ accountId });
    return { ok: true, login: result.login, ...result.rateLimit };
  } catch (cause) {
    return { ok: false, error: toSuiteError(cause) };
  }
}

/** The locale key and parameters of a successful test's line. */
export function testLine(outcome: Extract<TestOutcome, { ok: true }>): {
  key: string;
  params: Record<string, string | number>;
} {
  if (outcome.remaining === 0) return { key: 'accounts.testOkNoLimit', params: { login: outcome.login } };
  return {
    key: 'accounts.testOk',
    params: {
      login: outcome.login,
      remaining: outcome.remaining.toLocaleString(),
      time: formatTime(outcome.resetAt),
    },
  };
}
