<script setup lang="ts">
import { repoSlug, type RateLimitedData, type RemoteForbiddenData } from '@suite/contracts';
import { CommonButton, CommonKbd } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import EmptyState from '#app/shared/components/EmptyState.vue';
import { useHostText } from '../composables/nouns';
import type { EmptyState as State } from '../composables/model';
import { useReviewStore } from '../stores/review';

// The session panel's empty states (review design §4.2): one sentence and at most one primary action each.
const props = defineProps<{ state: State }>();
/** The list's keys: move, and open. */
const KEYS = ['↑', '↓', '↵'];
const { t } = useI18n();
const ht = useHostText();
const store = useReviewStore();

const slug = computed(() => (store.repository ? repoSlug(store.repository) : ''));
const expired = computed(() => store.account?.state === 'expired');
const installUrl = computed(
  () => (store.pullsError?.data as RemoteForbiddenData | undefined)?.installUrl ?? null,
);
const resetAt = computed(() => {
  const iso = (store.pullsError?.data as RateLimitedData | undefined)?.resetAt;
  const date = iso ? new Date(iso) : null;
  return date && !Number.isNaN(date.getTime())
    ? new Intl.DateTimeFormat(undefined, { timeStyle: 'short' }).format(date)
    : '';
});

const sentence = computed(() => {
  switch (props.state) {
    case 'signedOut':
      return expired.value ? ht('review.empty.signedOutExpired') : ht('review.empty.signedOut');
    case 'noRepository':
      return t('review.empty.noRepository');
    case 'notInstalled':
      return t('review.empty.notInstalled', { repository: slug.value });
    case 'rateLimited':
      return ht('review.empty.rateLimited', { time: resetAt.value });
    case 'noPulls':
      return ht(
        store.filter === 'all' ? 'review.empty.noOpenPulls' : `review.empty.noPulls.${store.filter}`,
        {
          repository: slug.value,
        },
      );
    default:
      return ht('review.empty.noSelection');
  }
});

/** The state's one action, or null. */
const action = computed((): { label: string; run(): void } | null => {
  switch (props.state) {
    case 'signedOut':
      return store.hasCommand('accounts.signIn')
        ? {
            label: ht(expired.value ? 'review.empty.signInAgain' : 'review.empty.signIn'),
            run: () => store.signIn(),
          }
        : null;
    case 'noRepository':
      return {
        label: t('review.command.chooseRepository'),
        run: () => store.runCommand('review.chooseRepository'),
      };
    case 'notInstalled':
      if (store.account?.auth === 'token')
        return store.hasCommand('accounts.manage')
          ? { label: t('review.empty.checkToken'), run: () => store.runCommand('accounts.manage') }
          : null;
      return installUrl.value
        ? { label: t('review.empty.install'), run: () => void store.openLink(installUrl.value ?? '') }
        : null;
    case 'rateLimited':
      return { label: t('review.empty.tryAgain'), run: () => store.runCommand('review.refresh') };
    case 'noPulls':
      return store.filter === 'all'
        ? {
            label: t('review.command.chooseRepository'),
            run: () => store.runCommand('review.chooseRepository'),
          }
        : { label: t('review.empty.showAll'), run: () => store.setFilter('all') };
    default:
      return null;
  }
});
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col p-4" :data-testid="`review.empty.${state}`">
    <EmptyState
      v-if="state === 'error' && store.pullsError"
      :title="t('review.error.pulls')"
      :error="store.pullsError"
      :retry="() => store.runCommand('review.refresh')"
    />
    <EmptyState v-else :title="sentence">
      <div v-if="action" class="flex justify-center">
        <CommonButton data-testid="review.empty.action" @click="action.run()">{{
          action.label
        }}</CommonButton>
      </div>
      <p v-if="state === 'noSelection'" class="text-text-3 flex items-center justify-center gap-1 text-xs">
        <CommonKbd v-for="key in KEYS" :key="key">{{ key }}</CommonKbd>
      </p>
    </EmptyState>
  </div>
</template>
