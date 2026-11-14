<script setup lang="ts">
import { toSuiteError, type Account, type SuiteError } from '@suite/contracts';
import {
  CommonBadge,
  CommonButton,
  CommonCard,
  CommonDropdownMenu,
  CommonDropdownMenuContent,
  CommonDropdownMenuItem,
  CommonDropdownMenuTrigger,
  CommonSpinner,
} from '@suite/ui-kit';
import { ExternalLink, KeyRound, MoreHorizontal } from '@lucide/vue';
import { onMounted, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import ErrorBlock from '#app/shared/components/ErrorBlock.vue';
import { useShell } from '#app/shell/use-shell';
import { expiryOf, formatDate, isExpired, revokeUrl } from '../composables/labels';
import { testAccount, type TestOutcome } from '../composables/test';
import { useAccountsStore } from '../stores/accounts';
import AccountTestOutcome from './AccountTestOutcome.vue';

// Settings → Accounts (review design §4.1): each sign-in with its host, login, kind and expiry, Test and Sign out;
// Sign in. Signing out can't revoke the authorization on GitHub (that needs the App's client secret), so it then links
// to GitHub's own settings. On GitLab (review Phase 3 plan §3.3.2) signing out revokes a sign-in made with a code,
// which can take a while, so it shows its progress; a pasted token is the user's to revoke on GitLab. UI-13 (board
// SetAccounts): "Add an account" is the page header's (AccountsActions); each sign-in is a row with its host's mark,
// "GitHub · @login", one line of host, kind and expiry, Sign in again when it has run out, and Test and Sign out in
// its ··· menu.
/** The host's mark (board SetAccounts v2): GitHub black (the primary fill), GitLab in amber. */
const MARK: Record<Account['kind'], string> = {
  github: 'bg-primary text-primary-foreground',
  gitlab: 'bg-warning-soft text-warning',
};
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

/** The row's name: "GitHub · @ana", with the account's own name when it has one. */
function title(account: Account): string {
  const parts = [t(`accounts.kind.${account.kind}`), t('accounts.login', { login: account.login })];
  if (account.name) parts.push(account.name);
  return parts.join(` ${t('accounts.separator')} `);
}

function expiryText(account: Account): string {
  const { key, date } = expiryOf(account);
  return date === undefined ? t(key) : t(key, { date: formatDate(date) });
}
</script>

<template>
  <div class="grid gap-3" data-testid="accounts.section">
    <ErrorBlock v-if="loadError" :error="loadError" :title="t('accounts.section.loadFailed')" />
    <p
      v-else-if="store.loaded && store.accounts.length === 0"
      class="text-text-2 text-sm"
      data-testid="accounts.list.empty"
    >
      {{ t('accounts.section.empty') }}
    </p>
    <ul v-if="store.accounts.length > 0" class="m-0 flex list-none flex-col gap-3 p-0">
      <li
        v-for="account in store.accounts"
        :key="account.id"
        :data-testid="`accounts.list.item.${account.id}`"
      >
        <CommonCard class="gap-1.5 p-4">
          <div class="flex items-center gap-3">
            <span
              class="flex size-10 shrink-0 items-center justify-center rounded-[11px] text-xs font-semibold"
              :class="MARK[account.kind]"
              aria-hidden="true"
              >{{ t(`accounts.mark.${account.kind}`) }}</span
            >
            <div class="min-w-0 flex-1">
              <p class="truncate text-sm font-medium" :data-testid="`accounts.list.title.${account.id}`">
                {{ t(`accounts.kind.${account.kind}`) }} {{ t('accounts.separator') }}
                <span :data-testid="`accounts.list.login.${account.id}`">{{
                  t('accounts.login', { login: account.login })
                }}</span>
                {{ account.name ? `${t('accounts.separator')} ${account.name}` : '' }}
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
            <CommonBadge
              :tone="isExpired(account) ? 'danger' : 'success'"
              :data-testid="`accounts.list.state.${account.id}`"
              >{{ t(isExpired(account) ? 'accounts.state.expired' : 'accounts.state.working') }}</CommonBadge
            >
            <CommonButton
              v-if="isExpired(account)"
              size="sm"
              variant="outline"
              :data-testid="`accounts.list.signInAgain.${account.id}`"
              @click="store.openSignIn(account.host, account.kind)"
              >{{ t('accounts.signInAgain') }}</CommonButton
            >
            <CommonDropdownMenu>
              <CommonDropdownMenuTrigger as-child>
                <CommonButton
                  variant="ghost"
                  size="icon-sm"
                  :disabled="signingOut !== null"
                  :aria-label="t('accounts.more', { name: title(account) })"
                  :data-testid="`accounts.list.more.${account.id}`"
                >
                  <MoreHorizontal aria-hidden="true" />
                </CommonButton>
              </CommonDropdownMenuTrigger>
              <CommonDropdownMenuContent align="end">
                <CommonDropdownMenuItem
                  :disabled="tests[account.id] === 'running'"
                  :data-testid="`accounts.list.test.${account.id}`"
                  @select="test(account)"
                  >{{ t('accounts.test') }}</CommonDropdownMenuItem
                >
                <CommonDropdownMenuItem
                  :data-testid="`accounts.list.signOut.${account.id}`"
                  @select="signOut(account)"
                  >{{ t('accounts.signOut') }}</CommonDropdownMenuItem
                >
              </CommonDropdownMenuContent>
            </CommonDropdownMenu>
          </div>
          <p
            v-if="tests[account.id] === 'running'"
            class="text-text-2 flex items-center gap-2 text-sm"
            role="status"
            :data-testid="`accounts.list.testing.${account.id}`"
          >
            <CommonSpinner class="size-3.5" />{{ t('accounts.testing') }}
          </p>
          <p
            v-if="signingOut === account.id"
            class="text-text-2 flex items-center gap-2 text-sm"
            role="status"
            :data-testid="`accounts.list.signingOut.${account.id}`"
          >
            <CommonSpinner class="size-3.5" />{{ t('accounts.signingOut') }}
          </p>
          <AccountTestOutcome
            :outcome="outcomeOf(account.id)"
            :testid="`accounts.list.testOk.${account.id}`"
          />
        </CommonCard>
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
    <p class="text-text-3 m-0 flex items-center gap-1.5 text-xs" data-testid="accounts.list.footnote">
      <KeyRound class="size-3.5 shrink-0" aria-hidden="true" />{{ t('accounts.section.footnote') }}
    </p>
  </div>
</template>
