import { suiteError, toSuiteError, type SuiteError } from '@suite/contracts';

import { errorText } from '#app/shared/error-text';
import type { FeatureContext } from '#app/shell/types';

// The feature context the manager's setup received, for the stores and commands, which run outside components.

let shared: FeatureContext | null = null;

/** Called by the feature's setup; returns the function that lets go of it. */
export function attachManager(ctx: FeatureContext): () => void {
  shared = ctx;
  return () => {
    if (shared === ctx) shared = null;
  };
}

export function manager(): FeatureContext {
  if (shared === null) throw suiteError('INTERNAL', 'The sites manager is not set up');
  return shared;
}

/**
 * Runs a core call and turns a failure into an error toast titled `title` (an i18n key) with the core's message. A
 * declined approval says nothing, and neither does a failure `onError` handles (it returns true). Resolves undefined
 * after a failure.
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
    const ctx = manager();
    ctx.toasts.show({
      kind: 'error',
      title: ctx.i18n.t(title),
      description: errorText(failure, ctx.i18n),
    });
    return undefined;
  }
}
