import type { ConfirmationRequired, SafetyOrigin } from '@suite/contracts';

import type { FeatureContext } from '../../../../../shell/types';

// Import, SQL files and restore write through the core's safety gate (SAFE-3). The first call goes without a token;
// when the core answers ConfirmationRequired, executionConfirm asks, and only a "yes" sends the token back.
// READ_ONLY_VIOLATION and every other error reject, for the dialog to show.

type Answer = { jobId: string } | ConfirmationRequired;

const needsConfirmation = (answer: Answer): answer is ConfirmationRequired =>
  'status' in answer && answer.status === 'needsConfirmation';

/** Resolves with the started job's id, or null when the user declined. `onAsk` sees the request before it shows. */
export async function submitConfirmed(
  ctx: FeatureContext,
  origin: SafetyOrigin,
  call: (confirmationToken?: string) => Promise<Answer>,
  onAsk?: (request: ConfirmationRequired) => void,
): Promise<string | null> {
  const first = await call();
  if (!needsConfirmation(first)) return first.jobId;
  onAsk?.(first);
  const confirmed = await ctx.services.get('executionConfirm').confirm({ ...first, origin });
  if (!confirmed) return null;
  const second = await call(first.token);
  if (needsConfirmation(second)) return null;
  return second.jobId;
}
