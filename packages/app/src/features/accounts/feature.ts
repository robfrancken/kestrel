import { suiteError } from '@suite/contracts';
import { LogIn, UserRound } from '@lucide/vue';

import { defineFeature, type FeatureContext } from '#app/shell/types';
import { accountsSection } from './sections/accounts';
import { useAccountsStore } from './stores/accounts';

// Accounts (review design §3.2, §4.1, RV2): sign-ins to GitHub that any applet may use. The sign-in dialog (the device
// flow or a personal access token, github.com or an Enterprise host) and Settings → Accounts. Suite-wide, so an applet
// opens sign-in by the command id `accounts.signIn`. See README.md.

let shared: FeatureContext | null = null;
/** The feature context `setup` received; commands run outside components. */
function feature(): FeatureContext {
  if (!shared) throw suiteError('INTERNAL', 'The accounts feature is not set up');
  return shared;
}

/** The host `accounts.signIn { host? }` names, or null for github.com; the dialog checks what was typed. */
function hostArg(args: unknown): string | null {
  const host = (args as { host?: unknown } | undefined)?.host;
  return typeof host === 'string' ? host : null;
}

export default defineFeature({
  id: 'accounts',
  overlays: [() => import('./components/AccountsOverlay.vue')],
  settingsSections: [accountsSection],
  commands: [
    {
      id: 'accounts.signIn',
      title: 'accounts.command.signIn',
      category: 'accounts.category',
      icon: LogIn,
      run: (args) => useAccountsStore().openSignIn(hostArg(args)),
    },
    {
      id: 'accounts.manage',
      title: 'accounts.command.manage',
      category: 'accounts.category',
      icon: UserRound,
      run: () => feature().commands.execute('settings.open', { section: 'accounts' }),
    },
  ],
  setup(ctx) {
    shared = ctx;
    const stop = useAccountsStore().listen(ctx.core);
    return () => {
      stop();
      if (shared === ctx) shared = null;
    };
  },
});
