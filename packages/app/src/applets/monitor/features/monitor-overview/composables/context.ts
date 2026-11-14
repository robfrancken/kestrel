import { suiteError } from '@suite/contracts';

import type { FeatureContext } from '#app/shell/types';

// The feature context the overview feature's setup received, for its stores and commands, which run outside components.

let shared: FeatureContext | null = null;

/** Called by the feature's setup; returns the function that lets go of it. */
export function attachOverview(ctx: FeatureContext): () => void {
  shared = ctx;
  return () => {
    if (shared === ctx) shared = null;
  };
}

export function overviewContext(): FeatureContext {
  if (shared === null) throw suiteError('INTERNAL', 'The monitor overview feature is not set up');
  return shared;
}
