import { toSuiteError, type SuiteError } from '@suite/contracts';

import type { CoreClient } from '#app/shell/types';

// Settings → Accounts' Test (review design §3.6): who the host says the account is and the requests left this hour,
// or why it failed.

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
