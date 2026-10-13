import { suiteError } from '@suite/contracts';
import { inject, type InjectionKey } from 'vue';

import type { Shell } from './shell';
import type { CoreClient, FeatureContext } from './types';

export const SHELL_KEY: InjectionKey<Shell> = Symbol('suite.shell');

/** The shell, inside its components. */
export function useShellInternal(): Shell {
  const shell = inject(SHELL_KEY, null);
  if (!shell) throw suiteError('INTERNAL', 'useShell() was called outside the app');
  return shell;
}

/** What a feature's components use: the same services its `setup` receives (spec 02 §9.1). */
export function useShell(): FeatureContext {
  return useShellInternal().featureContext;
}

/** The typed core client (spec 01 §5.3). Stable across core restarts. */
export function useCore(): CoreClient {
  return useShellInternal().core.client;
}
