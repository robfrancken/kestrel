import { suiteError, toSuiteError } from '@suite/contracts';

import { errorText } from '#app/shared/error-text';
import type { FeatureContext } from '#app/shell/types';

// The feature context `setup` received: the stores and commands run outside components.

let current: FeatureContext | null = null;

/** Called by the feature's setup; returns the function that lets go of it. */
export function attachWorkbench(ctx: FeatureContext): () => void {
  current = ctx;
  return () => {
    if (current === ctx) current = null;
  };
}

export function workbench(): FeatureContext {
  if (!current) throw suiteError('INTERNAL', 'The workbench feature is not set up');
  return current;
}

/**
 * Runs an action and shows an error toast titled `title` (an i18n key) when it fails; a cancelled prompt is no error.
 * Resolves undefined after a failure.
 */
export async function attempt<T>(title: string, action: () => Promise<T>): Promise<T | undefined> {
  try {
    return await action();
  } catch (error) {
    const e = toSuiteError(error);
    if (e.code !== 'PROMPT_CANCELLED' && e.code !== 'CANCELLED') {
      const ctx = workbench();
      ctx.toasts.show({ kind: 'error', title: ctx.i18n.t(title), description: errorText(e, ctx.i18n) });
    }
    return undefined;
  }
}
