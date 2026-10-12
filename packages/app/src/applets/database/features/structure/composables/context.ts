import { inject, type InjectionKey } from 'vue';

import { useShell } from '../../../../../shell/use-shell';
import type { FeatureContext } from '../../../../../shell/types';

// The feature context inside the feature's components. Tab components run inside the shell's app and use
// useShell(); the object dialogs (drop, rename…) open from menus where the shell renders nothing of ours, so they
// run as a small app of their own (dialog-host.ts) with the context provided under STRUCTURE_CONTEXT.

export const STRUCTURE_CONTEXT: InjectionKey<FeatureContext> = Symbol('structure.context');

export function useFeature(): FeatureContext {
  return inject(STRUCTURE_CONTEXT, null) ?? useShell();
}

export type Translate = (key: string, params?: Record<string, unknown>) => string;

/** The feature's translate function, safe to destructure. */
export function useT(): Translate {
  const feature = useFeature();
  return (key, params) => feature.i18n.t(key, params);
}
