import { ACCOUNT_KINDS, suiteError, type AccountKind } from '@suite/contracts';
import { LogIn, UserRound } from '@lucide/vue';

import { defineFeature, type FeatureContext } from '#app/shell/types';
import { accountsSection } from './sections/accounts';
import { useAccountsStore } from './stores/accounts';

// Accounts (review design §3.2, §4.1, RV2): sign-ins to GitHub and, from review Phase 3, GitLab that any applet may
// use. The sign-in dialog (the device flow or a personal access token; github.com or an Enterprise host, gitlab.com or
// a self-managed one) and Settings → Accounts. Suite-wide, so an applet opens sign-in by the command id
// `accounts.signIn`. See README.md.

let shared: FeatureContext | null = null;
/** The feature context `setup` received; commands run outside components. */
function feature(): FeatureContext {
  if (!shared) throw suiteError('INTERNAL', 'The accounts feature is not set up');
  return shared;
}

/**
 * What `accounts.signIn { host?, kind? }` names: the host, or null for the kind's own (the dialog checks what was
 * typed), and the kind of code host, or null to work it out from the host.
 */
function signInArgs(args: unknown): [host: string | null, kind: AccountKind | null] {
  const { host, kind } = (args ?? {}) as { host?: unknown; kind?: unknown };
  return [typeof host === 'string' ? host : null, ACCOUNT_KINDS.find((known) => known === kind) ?? null];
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
      run: (args) => useAccountsStore().openSignIn(...signInArgs(args)),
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
