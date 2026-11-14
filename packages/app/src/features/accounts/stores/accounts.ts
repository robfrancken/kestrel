import type { Account, AccountKind } from '@suite/contracts';
import { defineStore } from 'pinia';
import { shallowRef } from 'vue';

import type { CoreClient } from '#app/shell/types';

// Code-host sign-ins (review design §3.2, RV2), loaded when something first shows them and kept current by
// `accounts.changed` from any window. The sign-in dialog opens from here: commands set `signIn`, the overlay renders it.

export const useAccountsStore = defineStore('accounts', () => {
  const accounts = shallowRef<Account[]>([]);
  const loaded = shallowRef(false);
  /**
   * The sign-in dialog: null while it's closed, else the host it opens on (null: the kind's own) and the kind of code
   * host (null: the host's, as the dialog works it out).
   */
  const signIn = shallowRef<{ host: string | null; kind: AccountKind | null } | null>(null);
  /** Changes on every open, so a dialog opened again starts afresh. */
  const signInSeq = shallowRef(0);

  async function refresh(core: CoreClient): Promise<void> {
    accounts.value = await core.accounts.list();
    loaded.value = true;
  }

  /** Loads the accounts unless they are already here. */
  async function ensure(core: CoreClient): Promise<void> {
    if (!loaded.value) await refresh(core);
  }

  /** Refreshes on every `accounts.changed` once loaded; returns the function that stops. */
  function listen(core: CoreClient): () => void {
    return core.on('accounts.changed', () => {
      if (loaded.value) void refresh(core).catch(() => undefined);
    });
  }

  function openSignIn(host: string | null = null, kind: AccountKind | null = null): void {
    signIn.value = { host, kind };
    signInSeq.value += 1;
  }

  return { accounts, loaded, signIn, signInSeq, refresh, ensure, listen, openSignIn };
});
