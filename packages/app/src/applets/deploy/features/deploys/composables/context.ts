import {
  DEPLOY_REASONS,
  suiteError,
  toSuiteError,
  type DeployReason,
  type SuiteError,
} from '@suite/contracts';

import { errorText } from '#app/shared/error-text';
import { formatDateTime } from '#app/shared/dates';
import type { FeatureContext } from '#app/shell/types';

// The feature context the deploys feature's setup received, for the stores and commands, which run outside components;
// and how a refused deploy.* call reads. Every refusal carries `data.reason` (review of #147), so it is worded from the
// locale, never parsed from the core's message.

let shared: FeatureContext | null = null;

/** Called by the feature's setup; returns the function that lets go of it. */
export function attachDeploys(ctx: FeatureContext): () => void {
  shared = ctx;
  return () => {
    if (shared === ctx) shared = null;
  };
}

export function deploys(): FeatureContext {
  if (shared === null) throw suiteError('INTERNAL', 'The deploys feature is not set up');
  return shared;
}

/** A deploy.* refusal's reason, when it has one. */
export function reasonOf(error: SuiteError): DeployReason | null {
  const reason = error.data?.['reason'];
  return (DEPLOY_REASONS as readonly unknown[]).includes(reason) ? (reason as DeployReason) : null;
}

/**
 * A failure in words: a deploy refusal from the locale (the lock's owner and age for DEPLOY_LOCKED), else the core's,
 * as for a reason this feature has no string for (a Server page's, which the servers feature words).
 */
export function failureText(error: SuiteError, i18n: FeatureContext['i18n']): string {
  const reason = reasonOf(error);
  if (reason === 'locked') {
    const by = error.data?.['by'];
    const since = error.data?.['since'];
    return i18n.t('deploy.reason.locked', {
      by: typeof by === 'string' ? by : '',
      since: typeof since === 'string' ? formatDateTime(since) : '',
    });
  }
  if (reason !== null) {
    // vue-i18n answers a missing key with the key itself: a reason without a string here keeps the core's words.
    const key = `deploy.reason.${reason}`;
    const text = i18n.t(key);
    if (text !== key) return text;
  }
  return errorText(error, i18n);
}

/**
 * Runs a core call and turns a failure into an error toast titled `title` (an i18n key). A declined prompt says
 * nothing. Resolves undefined after a failure, and calls `onError` first when the caller handles one itself.
 */
export async function tryCore<T>(
  title: string,
  call: () => Promise<T>,
  onError?: (error: SuiteError) => boolean,
): Promise<T | undefined> {
  try {
    return await call();
  } catch (error) {
    const failure = toSuiteError(error);
    if (failure.code === 'PROMPT_CANCELLED' || failure.code === 'CANCELLED') return undefined;
    if (onError?.(failure) === true) return undefined;
    const ctx = deploys();
    ctx.toasts.show({ kind: 'error', title: ctx.i18n.t(title), description: failureText(failure, ctx.i18n) });
    return undefined;
  }
}
