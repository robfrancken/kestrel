import { inject, type InjectionKey } from 'vue';

import type { FeatureContext } from '../../../../../shell/types';

// The safety feature mounts its dialogs in a small app of its own (see feature.ts), which has no shell i18n or
// injection; its components get the feature context through this key instead.

export const SAFETY_CONTEXT: InjectionKey<FeatureContext> = Symbol('safety.context');

export function useSafetyContext(): FeatureContext {
  const ctx = inject(SAFETY_CONTEXT, null);
  if (!ctx) throw new Error('safety dialogs mounted outside the safety feature');
  return ctx;
}
