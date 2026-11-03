<script setup lang="ts">
import { toSuiteError, type Account, type SuiteError } from '@suite/contracts';
import { CommonButton, CommonSpinner } from '@suite/ui-kit';
import { ExternalLink, LogIn } from '@lucide/vue';
import { onMounted, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import ErrorBlock from '#app/shared/components/ErrorBlock.vue';
import StatusPill from '#app/shared/components/StatusPill.vue';
import { useShell } from '#app/shell/use-shell';
import { expiryOf, formatDate, isExpired, revokeUrl } from '../composables/labels';
import { testAccount, type TestOutcome } from '../composables/test';
import { useAccountsStore } from '../stores/accounts';
import AccountTestOutcome from './AccountTestOutcome.vue';

// Settings → Accounts (review design §4.1): each sign-in with its host, login, kind and expiry, Test and Sign out;
// Sign in. Signing out can't revoke the authorization on GitHub (that needs the App's client secret), so it then links
// to GitHub's own settings. On GitLab (review Phase 3 plan §3.3.2) signing out revokes a sign-in made with a code,
// which can take a while, so it shows its progress; a pasted token is the user's to revoke on GitLab.
const ctx = useShell();
const { t } = useI18n();
const store = useAccountsStore();
const tests = shallowRef<Record<string, TestOutcome | 'running'>>({});
const loadError = shallowRef<SuiteError | null>(null);
const signOutError = shallowRef<SuiteError | null>(null);
/** The account just signed out, for the link to revoke it on its host. */
const signedOut = shallowRef<Pick<Account, 'kind' | 'host' | 'auth'> | null>(null);
/** The account being signed out. */
const signingOut = shallowRef<string | null>(null);

onMounted(async () => {
  try {
    await store.refresh(ctx.core);
    loadError.value = null;
  } catch (cause) {
    loadError.value = toSuiteError(cause);
  }
});

async function test(account: Account): Promise<void> {
  tests.value = { ...tests.value, [account.id]: 'running' };
  const outcome = await testAccount(ctx.core, account.id);
  tests.value = { ...tests.value, [account.id]: outcome };
}

const outcomeOf = (accountId: string): TestOutcome | null => {
  const outcome = tests.value[accountId];
  return outcome === undefined || outcome === 'running' ? null : outcome;
};

// Set before the confirm, so a double press asks, and signs out, once.
let asking = false;

async function signOut(account: Account): Promise<void> {
  if (asking || signingOut.value !== null) return;
  asking = true;
  signOutError.value = null;
  const confirmed = await ctx.dialogs
    .confirm({
      title: t('accounts.signOutTitle', { host: account.host }),
      message: t(account.kind === 'gitlab' ? 'accounts.signOutMessageGitLab' : 'accounts.signOutMessage', {
        host: account.host,
      }),
      confirmLabel: t('accounts.signOut'),
      destructive: true,
    })
    .finally(() => (asking = false));
  if (!confirmed) return;
  signingOut.value = account.id;
  try {
    await ctx.core.accounts.remove({ accountId: account.id });
    signedOut.value = { kind: account.kind, host: account.host, auth: account.auth };
    await store.refresh(ctx.core);
  } catch (cause) {
    signOutError.value = toSuiteError(cause);
  } finally {
    signingOut.value = null;
  }
}

function openRevoke(account: Pick<Account, 'kind' | 'host' | 'auth'>): void {
  void ctx.platform.openExternal(revokeUrl(account)).catch(() => undefined);
}

function expiryText(account: Account): string {
  const { key, date } = expiryOf(account);
  return date === undefined ? t(key) : t(key, { date: formatDate(date) });
}
</script>

<template>
  <div class="grid gap-3" data-testid="accounts.section">
    <p class="text-text-2 text-sm">{{ t('accounts.section.intro') }}</p>
    <CommonButton
      size="sm"
      class="justify-self-start"
      data-testid="accounts.list.signIn"
      @click="store.openSignIn()"
    >
      <LogIn class="size-3.5" />{{ t('accounts.section.signIn') }}
    </CommonButton>
    <ErrorBlock v-if="loadError" :error="loadError" :title="t('accounts.section.loadFailed')" />
    <p
      v-else-if="store.loaded && store.accounts.length === 0"
      class="text-text-2 text-sm"
      data-testid="accounts.list.empty"
    >
      {{ t('accounts.section.empty') }}
    </p>
    <ul class="grid gap-2">
      <li
        v-for="account in store.accounts"
        :key="account.id"
        class="bg-surface-1 border-line grid gap-2 rounded-xl border p-3"
        :data-testid="`accounts.list.item.${account.id}`"
      >
        <div class="flex items-center gap-2">
          <div class="min-w-0 flex-1">
            <p class="truncate text-sm font-medium">
              <span :data-testid="`accounts.list.login.${account.id}`">{{
                t('accounts.login', { login: account.login })
              }}</span>
              <span v-if="account.name" class="text-text-2 font-normal">
                <span class="mx-1">{{ t('accounts.separator') }}</span
                >{{ account.name }}
              </span>
            </p>
            <p class="text-text-2 truncate text-xs">
              <span class="font-mono" :data-testid="`accounts.list.host.${account.id}`">{{
                account.host
              }}</span>
              {{ t('accounts.separator') }} {{ t(`accounts.auth.${account.auth}`) }}
              {{ t('accounts.separator') }}
              <span :data-testid="`accounts.list.expiry.${account.id}`">{{ expiryText(account) }}</span>
            </p>
          </div>
          <StatusPill v-if="isExpired(account)" tone="danger" :label="t('accounts.expired')" />
          <CommonButton
            v-if="isExpired(account)"
            size="sm"
            :data-testid="`accounts.list.signInAgain.${account.id}`"
            @click="store.openSignIn(account.host, account.kind)"
            >{{ t('accounts.signInAgain') }}</CommonButton
          >
          <CommonButton
            size="sm"
            variant="outline"
            :disabled="tests[account.id] === 'running'"
            :data-testid="`accounts.list.test.${account.id}`"
            @click="test(account)"
            >{{ tests[account.id] === 'running' ? t('accounts.testing') : t('accounts.test') }}</CommonButton
          >
          <CommonButton
            size="sm"
            variant="ghost"
            :disabled="signingOut !== null"
            :data-testid="`accounts.list.signOut.${account.id}`"
            @click="signOut(account)"
            >{{ t('accounts.signOut') }}</CommonButton
          >
        </div>
        <p
          v-if="signingOut === account.id"
          class="text-text-2 flex items-center gap-2 text-sm"
          role="status"
          :data-testid="`accounts.list.signingOut.${account.id}`"
        >
          <CommonSpinner class="size-3.5" />{{ t('accounts.signingOut') }}
        </p>
        <AccountTestOutcome :outcome="outcomeOf(account.id)" :testid="`accounts.list.testOk.${account.id}`" />
      </li>
    </ul>
    <div
      v-if="signedOut"
      class="text-text-2 flex flex-wrap items-center gap-2 text-sm"
      role="status"
      data-testid="accounts.list.signedOut"
    >
      <span>{{
        t(signedOut.kind === 'gitlab' ? 'accounts.signedOutGitLab' : 'accounts.signedOut', {
          host: signedOut.host,
        })
      }}</span>
      <CommonButton
        size="sm"
        variant="outline"
        data-testid="accounts.list.revoke"
        @click="openRevoke(signedOut)"
      >
        <ExternalLink class="size-3.5" />{{
          t(signedOut.kind === 'gitlab' ? 'accounts.openRevokeGitLab' : 'accounts.openRevoke')
        }}
      </CommonButton>
    </div>
    <ErrorBlock v-if="signOutError" :error="signOutError" :title="t('accounts.signOutFailed')" />
  </div>
</template>
