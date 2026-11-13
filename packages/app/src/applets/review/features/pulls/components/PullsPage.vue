<script setup lang="ts">
import { PULL_FILTERS, repoSlug, type PullFilter } from '@suite/contracts';
import { ChevronDown } from '@lucide/vue';
import {
  CommonButton,
  CommonDropdownMenu,
  CommonDropdownMenuContent,
  CommonDropdownMenuItem,
  CommonDropdownMenuLabel,
  CommonDropdownMenuRadioGroup,
  CommonDropdownMenuRadioItem,
  CommonDropdownMenuSeparator,
  CommonDropdownMenuTrigger,
  CommonPageHeader,
  CommonSkeleton,
  CommonStatusLine,
} from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { useHostText } from '../composables/nouns';
import { groupPulls, repoKey, sameRepo, type EmptyState } from '../composables/model';
import { useReviewStore } from '../stores/review';
import EmptyView from './EmptyView.vue';
import PullList from './PullList.vue';

// The page of pull requests (UI design pass, board AirList; review design §4.1): its header says how many are open and
// how many wait for you, with Another repository (This project, recent, Choose repository…) and a ··· menu for Refresh,
// the filter and the account. Under it, the list, or §4.2's empty state in its place.
const props = defineProps<{ state: EmptyState }>();
const { t } = useI18n();
const ht = useHostText();
const store = useReviewStore();

const others = computed(() => store.recent.filter((repo) => !sameRepo(repo, store.projectRepo)));
// Why Refresh is off (UI clarity, pass 2), the first reason that holds: its tooltip says so.
const refreshWhy = computed(() => {
  if (store.repository === null) return t('review.why.noRepository');
  return store.loadingPulls ? t('review.why.loadingPulls') : undefined;
});
const listed = computed(() => props.state === 'noSelection' || props.state === 'noPulls');
const loading = computed(() => props.state === 'noPulls' && store.loadingPulls);

const status = computed(() => {
  const repo = store.repository;
  if (!listed.value || loading.value || repo === null) return '';
  const n = store.pulls.length;
  const waiting = groupPulls(store.pulls).waiting.length;
  const open = ht(`review.pulls.status.${store.filter}`, { n, repository: repoSlug(repo) });
  return `${open} ${t('review.pulls.waiting', { n: waiting }, waiting)}`;
});
</script>

<template>
  <div
    class="mx-auto flex w-full max-w-[720px] flex-col gap-8 px-6 pt-12 pb-14 sm:px-12"
    data-testid="review.pulls"
  >
    <CommonPageHeader
      :title="ht('review.pulls.title')"
      :menu-label="ht('review.pulls.menu')"
      data-testid="review.pulls.header"
    >
      <template v-if="status" #status>
        <CommonStatusLine data-testid="review.pulls.status">{{ status }}</CommonStatusLine>
      </template>
      <template #actions>
        <CommonDropdownMenu>
          <CommonDropdownMenuTrigger as-child>
            <CommonButton variant="secondary" data-testid="review.repo.picker">
              {{ store.repository ? t('review.repo.another') : t('review.repo.none') }}
              <ChevronDown class="text-text-3 size-3.5 shrink-0" aria-hidden="true" />
            </CommonButton>
          </CommonDropdownMenuTrigger>
          <CommonDropdownMenuContent align="end" class="w-64" data-testid="review.repo.menu">
            <template v-if="store.projectRepo">
              <CommonDropdownMenuLabel class="text-text-3 text-xs font-medium">{{
                t('review.repo.thisProject')
              }}</CommonDropdownMenuLabel>
              <CommonDropdownMenuItem
                :data-testid="`review.repo.item.${repoSlug(store.projectRepo)}`"
                @select="void store.chooseRepository(store.projectRepo)"
                >{{ repoSlug(store.projectRepo) }}</CommonDropdownMenuItem
              >
            </template>
            <template v-if="others.length > 0">
              <CommonDropdownMenuLabel class="text-text-3 text-xs font-medium">{{
                t('review.repo.recent')
              }}</CommonDropdownMenuLabel>
              <CommonDropdownMenuItem
                v-for="repo in others"
                :key="repoKey(repo)"
                :data-testid="`review.repo.item.${repoSlug(repo)}`"
                @select="void store.chooseRepository(repo)"
                >{{ repoSlug(repo) }}</CommonDropdownMenuItem
              >
            </template>
            <CommonDropdownMenuSeparator v-if="store.projectRepo || others.length > 0" />
            <CommonDropdownMenuItem
              data-testid="review.repo.choose"
              @select="store.runCommand('review.chooseRepository')"
              >{{ t('review.command.chooseRepository') }}</CommonDropdownMenuItem
            >
          </CommonDropdownMenuContent>
        </CommonDropdownMenu>
      </template>
      <template #menu>
        <CommonDropdownMenuItem
          :disabled="refreshWhy !== undefined"
          :title="refreshWhy"
          data-testid="review.pulls.refresh"
          @select="store.runCommand('review.refresh')"
          >{{ ht('review.command.refresh') }}</CommonDropdownMenuItem
        >
        <template v-if="listed">
          <CommonDropdownMenuSeparator />
          <CommonDropdownMenuLabel class="text-text-3 text-xs font-medium">{{
            t('review.pulls.filter.label')
          }}</CommonDropdownMenuLabel>
          <CommonDropdownMenuRadioGroup
            :model-value="store.filter"
            data-testid="review.pulls.filter"
            @update:model-value="(value) => store.setFilter(value as PullFilter)"
          >
            <CommonDropdownMenuRadioItem
              v-for="value in PULL_FILTERS"
              :key="value"
              :value="value"
              :data-testid="`review.pulls.filter.${value}`"
              >{{ t(`review.pulls.filter.${value}`) }}</CommonDropdownMenuRadioItem
            >
          </CommonDropdownMenuRadioGroup>
        </template>
        <CommonDropdownMenuSeparator />
        <CommonDropdownMenuLabel
          v-if="store.account"
          class="grid gap-0.5 font-normal"
          data-testid="review.account"
        >
          <span class="text-text truncate text-sm">{{
            t('review.account.login', { login: store.account.login })
          }}</span>
          <span class="text-text-3 truncate text-xs">{{
            store.account.state === 'expired'
              ? t('review.account.expired', { host: store.account.host })
              : store.account.host
          }}</span>
        </CommonDropdownMenuLabel>
        <CommonDropdownMenuLabel
          v-else
          class="text-text-2 text-xs font-normal"
          data-testid="review.account"
          >{{ t('review.account.signedOut') }}</CommonDropdownMenuLabel
        >
        <CommonDropdownMenuItem
          v-if="store.hasCommand('accounts.signIn') && (!store.account || store.account.state === 'expired')"
          data-testid="review.account.signIn"
          @select="store.signIn()"
          >{{ ht('review.account.signIn') }}</CommonDropdownMenuItem
        >
        <CommonDropdownMenuItem
          v-if="store.hasCommand('accounts.manage')"
          data-testid="review.account.manage"
          @select="store.runCommand('accounts.manage')"
          >{{ t('review.account.manage') }}</CommonDropdownMenuItem
        >
      </template>
    </CommonPageHeader>
    <div
      v-if="loading"
      class="grid gap-3"
      role="status"
      :aria-label="ht('review.pulls.loading')"
      data-testid="review.pulls.loading"
    >
      <CommonSkeleton v-for="n in 3" :key="n" class="h-10 w-full" />
    </div>
    <PullList v-else-if="state === 'noSelection'" />
    <EmptyView v-else :state="state" />
  </div>
</template>
