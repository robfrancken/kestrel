import { toSuiteError, type SecurityOperation, type SuiteError } from '@suite/contracts';

import type { FeatureContext } from '#app/shell/types';

// Applying the staged changes (WP 5.11 plan §2.9): users.apply; when the core asks, the safety feature's dialog, under
// origin `admin`, with the button saying how many statements run; then the call again with the token. A failure
// part-way reports how many statements stayed applied, outside a transaction.

export type ApplyOutcome =
  | { status: 'applied'; executed: number }
  | { status: 'cancelled' }
  | { status: 'failed'; error: SuiteError; executed: number | null };

export async function applyChanges(
  ctx: Pick<FeatureContext, 'core' | 'services' | 'i18n'>,
  args: { connectionId: string; operations: SecurityOperation[]; statements: number },
): Promise<ApplyOutcome> {
  const { connectionId, operations, statements } = args;
  try {
    let answer = await ctx.core.users.apply({ connectionId, operations });
    if (answer.status === 'needsConfirmation') {
      const confirmed = await ctx.services.get('executionConfirm').confirm({
        ...answer,
        origin: 'admin',
        note: ctx.i18n.t('users.review.note'),
        action: ctx.i18n.t('users.review.apply', { count: statements }),
      });
      if (!confirmed) return { status: 'cancelled' };
      answer = await ctx.core.users.apply({ connectionId, operations, confirmationToken: answer.token });
      if (answer.status === 'needsConfirmation') return { status: 'cancelled' };
    }
    return { status: 'applied', executed: answer.executed };
  } catch (cause) {
    const error = toSuiteError(cause);
    const executed = error.data?.['executedStatements'];
    return { status: 'failed', error, executed: typeof executed === 'number' ? executed : null };
  }
}

/** The locale key and parameters for a refusal the core names (`data.reason`), or null for any other error. */
export function refusalOf(error: SuiteError): { key: string; params: Record<string, unknown> } | null {
  const reason = error.data?.['reason'];
  if (reason === 'missingPrivilege')
    return {
      key: 'users.refusal.missingPrivilege',
      params: { privilege: typeof error.data?.['privilege'] === 'string' ? error.data['privilege'] : '' },
    };
  if (
    typeof reason === 'string' &&
    ['ownAccount', 'oneDatabase', 'tooManyStatements', 'inProgress', 'hasDependents'].includes(reason)
  )
    return { key: `users.refusal.${reason}`, params: {} };
  if (error.code === 'READ_ONLY_VIOLATION') return { key: 'users.refusal.readOnly', params: {} };
  return null;
}
