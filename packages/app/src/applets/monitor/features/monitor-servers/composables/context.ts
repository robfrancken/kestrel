import { suiteError } from '@suite/contracts';

import type { FeatureContext } from '#app/shell/types';

// The feature context the servers feature's setup received, for its stores, which run outside components.

let shared: FeatureContext | null = null;

/** Called by the feature's setup; returns the function that lets go of it. */
export function attachServers(ctx: FeatureContext): () => void {
  shared = ctx;
  return () => {
    if (shared === ctx) shared = null;
  };
}

export function serversContext(): FeatureContext {
  if (shared === null) throw suiteError('INTERNAL', 'The monitor servers feature is not set up');
  return shared;
}
