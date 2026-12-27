<script setup lang="ts">
import { appletName } from '@suite/brand';
import { repoSlug, type RateLimitedData, type RemoteForbiddenData } from '@suite/contracts';
import { ClipboardCheck } from '@lucide/vue';
import { CommonButton } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import EmptyState from '#app/shared/components/EmptyState.vue';
import { useHostText } from '../composables/nouns';
import type { EmptyState as State } from '../composables/model';
import { useReviewStore } from '../stores/review';

// The page of pull requests' empty states (review design §4.2): one sentence and at most one primary action each. A
// repository the host can't find, or the account can't see, offers another repository, then a way to let the account
// see it: the App's install page, or the token's access (hunt 6 F1). It sits under the page's title, so it drops the
// empty state's side padding to line up with it; `page` shows it as the whole screen instead, led by the applet's tile
// and name as every applet's first screen is (signed out: there is nothing to list yet; board PatEmpty).
const props = defineProps<{ state: Exclude<State, 'noSelection'>; page?: boolean }>();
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
    case 'notFound':
      return ht(`review.empty.notFound.${store.account?.auth === 'token' ? 'token' : 'app'}`, {
        repository: slug.value,
      });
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
      return '';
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
    case 'notFound':
      return {
        label: t('review.empty.chooseAnother'),
        run: () => store.runCommand('review.chooseRepository'),
      };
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

/** A second, lesser action: for a repository it can't find, the way to let the account see it. */
const secondary = computed((): { label: string; run(): void } | null => {
  if (props.state !== 'notFound') return null;
  if (store.account?.auth === 'token')
    return store.hasCommand('accounts.manage')
      ? { label: t('review.empty.checkToken'), run: () => store.runCommand('accounts.manage') }
      : null;
  return installUrl.value
    ? { label: t('review.empty.install'), run: () => void store.openLink(installUrl.value ?? '') }
    : null;
});
</script>

<template>
  <div
    :class="page ? 'flex min-h-0 flex-1 flex-col' : 'flex flex-col'"
    :data-testid="`review.empty.${state}`"
  >
    <EmptyState
      v-if="state === 'error' && store.pullsError"
      class="px-0"
      :title="t('review.error.pulls')"
      :error="store.pullsError"
      :retry="() => store.runCommand('review.refresh')"
    />
    <EmptyState
      v-else
      :size="page ? 'page' : 'panel'"
      :align="page ? 'center' : 'start'"
      :class="page ? '' : 'px-0'"
      :eyebrow="page ? appletName('review') : undefined"
      :title="sentence"
    >
      <template v-if="page" #icon><ClipboardCheck aria-hidden="true" /></template>
      <div v-if="action" class="flex flex-wrap items-center gap-2">
        <CommonButton data-testid="review.empty.action" @click="action.run()">{{
          action.label
        }}</CommonButton>
        <CommonButton
          v-if="secondary"
          variant="outline"
          data-testid="review.empty.secondary"
          @click="secondary.run()"
          >{{ secondary.label }}</CommonButton
        >
      </div>
    </EmptyState>
  </div>
</template>
