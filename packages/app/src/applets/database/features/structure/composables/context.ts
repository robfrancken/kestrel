import { inject, type InjectionKey } from 'vue';

import { useShell } from '#app/shell/use-shell';
import type { FeatureContext } from '#app/shell/types';

// The feature context inside the feature's components. Tab components run inside the shell's app and use
// useShell(); the object dialogs (drop, rename…) open from menus where the shell renders nothing of ours, so they
// run as a small app of their own (dialog-host.ts) with the context provided under STRUCTURE_CONTEXT.

export const STRUCTURE_CONTEXT: InjectionKey<FeatureContext> = Symbol('structure.context');

export function useFeature(): FeatureContext {
  return inject(STRUCTURE_CONTEXT, null) ?? useShell();
}

/** `plural` picks a message's plural form, as the shell's `i18n.t` does ("{count} column | {count} columns"). */
export type Translate = (key: string, params?: Record<string, unknown>, plural?: number) => string;

/** The feature's translate function, safe to destructure. */
export function useT(): Translate {
  const feature = useFeature();
  return (key, params, plural) => feature.i18n.t(key, params, plural);
}
