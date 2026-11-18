import type { Account, PullToTest } from '@suite/contracts';
import { defineStore } from 'pinia';
import { computed, shallowRef } from 'vue';

import type { FeatureContext } from '#app/shell/types';

// What waits for you to test, for Home's row (review Phase 2 plan §3.8, REVIEW-16; UI design pass §3):
// review.pulls.toTest, read once the app has an account and again on review.sessions.changed and accounts.changed, at
// most once a minute: each read is one GitHub search per account, and search allows 30 a minute. Without an account it
// never asks, and the row says to add one. A read that fails keeps what the row shows.

export const REFRESH_MS = 60_000;

export const useToTestStore = defineStore('review.toTest', () => {
  const accounts = shallowRef<Account[]>([]);
  const items = shallowRef<PullToTest[]>([]);
  const unreachable = shallowRef<string[]>([]);

  const shown = computed(() => accounts.value.length > 0);
  const empty = computed(() => items.value.length === 0 && unreachable.value.length === 0);

  function listen(ctx: FeatureContext): () => void {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let lastRead = Number.NEGATIVE_INFINITY;
    let request = 0;

    const read = async (): Promise<void> => {
      if (stopped || accounts.value.length === 0) return;
      lastRead = Date.now();
      const mine = ++request;
      const found = await ctx.core.review.pulls.toTest().catch(() => null);
      if (stopped || mine !== request || found === null) return;
      items.value = found.items;
      unreachable.value = found.unreachable;
    };
    /** Reads now, or a minute after the last read, once however often it is asked meanwhile. */
    const soon = (): void => {
      if (timer !== null) return;
      timer = setTimeout(
        () => {
          timer = null;
          void read();
        },
        Math.max(0, lastRead + REFRESH_MS - Date.now()),
      );
    };
    const loadAccounts = async (): Promise<void> => {
      const found = await ctx.core.accounts.list().catch(() => null);
      if (!stopped && found !== null) accounts.value = found;
    };

    void loadAccounts().then(read);
    const offs = [
      ctx.core.on('review.sessions.changed', soon),
      ctx.core.on('accounts.changed', () => void loadAccounts().then(soon)),
    ];
    return () => {
      stopped = true;
      for (const off of offs) off();
      if (timer !== null) clearTimeout(timer);
    };
  }

  return { accounts, items, unreachable, shown, empty, listen };
});
