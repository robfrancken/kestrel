<script setup lang="ts">
import { PULL_FILTERS, repoSlug, type PullFilter } from '@suite/contracts';
import { ChevronDown, CircleUserRound, RefreshCw } from '@lucide/vue';
import {
  CommonButton,
  CommonDropdownMenu,
  CommonDropdownMenuContent,
  CommonDropdownMenuItem,
  CommonDropdownMenuLabel,
  CommonDropdownMenuSeparator,
  CommonDropdownMenuTrigger,
  CommonToggleGroup,
  CommonToggleGroupItem,
} from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { useHostText } from '../composables/nouns';
import { repoKey, sameRepo } from '../composables/model';
import { useReviewStore } from '../stores/review';
import PullList from './PullList.vue';

// The sidebar (review design §4.1): the repository picker (This project, recent, Choose repository…), the account
// chip, refresh, the filter, and the pull request list.
const { t } = useI18n();
const ht = useHostText();
const store = useReviewStore();

const others = computed(() => store.recent.filter((repo) => !sameRepo(repo, store.projectRepo)));
// Why Refresh is off (UI clarity, pass 2), the first reason that holds: its tooltip says so.
const refreshWhy = computed(() => {
  if (store.repository === null) return t('review.why.noRepository');
  return store.loadingPulls ? t('review.why.loadingPulls') : undefined;
});
const listed = computed(() => store.signedIn && store.repository !== null && store.pullsError === null);

const initials = computed(() =>
  (store.account?.login ?? '')
    .replace(/[^A-Za-z0-9]/g, '')
    .slice(0, 2)
    .toUpperCase(),
);
</script>

<template>
  <aside
    class="flex h-full min-h-0 flex-col"
    :aria-label="ht('review.sidebar.label')"
    data-testid="review.sidebar"
  >
    <div class="flex h-[40px] shrink-0 items-center gap-1 pr-1.5 pl-2">
      <CommonDropdownMenu>
        <CommonDropdownMenuTrigger as-child>
          <CommonButton
            variant="ghost"
            size="xs"
            class="text-text min-w-0 flex-1 justify-start font-medium"
            :aria-label="t('review.repo.picker')"
            data-testid="review.repo.picker"
          >
            <span class="truncate">{{
              store.repository ? repoSlug(store.repository) : t('review.repo.none')
            }}</span>
            <ChevronDown class="text-text-3 size-3.5 shrink-0" aria-hidden="true" />
          </CommonButton>
        </CommonDropdownMenuTrigger>
        <CommonDropdownMenuContent align="start" class="w-64" data-testid="review.repo.menu">
          <template v-if="store.projectRepo">
            <CommonDropdownMenuLabel class="text-text-3 text-xs font-medium">{{
              t('review.repo.thisProject')
            }}</CommonDropdownMenuLabel>
            <CommonDropdownMenuItem
              :data-testid="`review.repo.item.${repoSlug(store.projectRepo)}`"
              @select="store.chooseRepository(store.projectRepo)"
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
              @select="store.chooseRepository(repo)"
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
      <CommonDropdownMenu>
        <CommonDropdownMenuTrigger as-child>
          <CommonButton
            variant="ghost"
            size="icon-xs"
            class="text-text-2 size-6 shrink-0 rounded-full text-[10px] font-semibold"
            :class="store.account?.state === 'expired' ? 'text-warning' : ''"
            :aria-label="
              store.account
                ? t('review.account.label', { login: store.account.login, host: store.account.host })
                : t('review.account.signedOut')
            "
            :title="
              store.account
                ? t('review.account.label', { login: store.account.login, host: store.account.host })
                : t('review.account.signedOut')
            "
            data-testid="review.account.chip"
          >
            <span v-if="store.account" aria-hidden="true">{{ initials }}</span>
            <CircleUserRound v-else class="size-4" aria-hidden="true" />
          </CommonButton>
        </CommonDropdownMenuTrigger>
        <CommonDropdownMenuContent align="end" class="w-60" data-testid="review.account.menu">
          <CommonDropdownMenuLabel v-if="store.account" class="grid gap-0.5 font-normal">
            <span class="text-text truncate text-sm">{{
              t('review.account.login', { login: store.account.login })
            }}</span>
            <span class="text-text-3 truncate text-xs">{{
              store.account.state === 'expired'
                ? t('review.account.expired', { host: store.account.host })
                : store.account.host
            }}</span>
          </CommonDropdownMenuLabel>
          <CommonDropdownMenuLabel v-else class="text-text-2 text-xs font-normal">{{
            t('review.account.signedOut')
          }}</CommonDropdownMenuLabel>
          <CommonDropdownMenuSeparator
            v-if="store.hasCommand('accounts.signIn') || store.hasCommand('accounts.manage')"
          />
          <CommonDropdownMenuItem
            v-if="
              store.hasCommand('accounts.signIn') && (!store.account || store.account.state === 'expired')
            "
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
        </CommonDropdownMenuContent>
      </CommonDropdownMenu>
      <CommonButton
        variant="ghost"
        size="icon-xs"
        class="text-text-2 shrink-0"
        :disabled="store.repository === null || store.loadingPulls"
        :aria-label="t('review.command.refresh')"
        :title="refreshWhy ?? t('review.command.refresh')"
        data-testid="review.pulls.refresh"
        @click="store.runCommand('review.refresh')"
      >
        <RefreshCw class="size-3.5" aria-hidden="true" />
      </CommonButton>
    </div>
    <div v-if="listed" class="shrink-0 px-2 pb-2">
      <CommonToggleGroup
        type="single"
        variant="outline"
        size="sm"
        :spacing="0"
        :model-value="store.filter"
        :aria-label="t('review.pulls.filter.label')"
        class="w-full"
        data-testid="review.pulls.filter"
        @update:model-value="(value) => value && store.setFilter(value as PullFilter)"
      >
        <CommonToggleGroupItem
          v-for="value in PULL_FILTERS"
          :key="value"
          :value="value"
          class="h-7 flex-1 px-1.5 text-xs"
          :data-testid="`review.pulls.filter.${value}`"
          >{{ t(`review.pulls.filter.${value}`) }}</CommonToggleGroupItem
        >
      </CommonToggleGroup>
    </div>
    <PullList v-if="listed" />
    <div v-else class="flex-1" />
  </aside>
</template>
