<script setup lang="ts">
import { PULL_FILTERS, repoSlug, type PullFilter } from '@suite/contracts';
import { ChevronDown, ClipboardCheck, Clock, Folder, GitBranch, RotateCw } from '@lucide/vue';
import {
  CommonBadge,
  CommonButton,
  CommonChip,
  CommonDropdownMenu,
  CommonDropdownMenuContent,
  CommonDropdownMenuItem,
  CommonDropdownMenuLabel,
  CommonDropdownMenuRadioGroup,
  CommonDropdownMenuRadioItem,
  CommonDropdownMenuSeparator,
  CommonDropdownMenuTrigger,
  CommonPageHeader,
  CommonLoadingRows,
  CommonStatTile,
} from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { useHostText } from '../composables/nouns';
import { pullStats, repoKey, sameRepo, type EmptyState } from '../composables/model';
import { useReviewStore } from '../stores/review';
import EmptyView from './EmptyView.vue';
import PullList from './PullList.vue';

// The page of pull requests (UI design pass v2, board AirList; review design §4.1): its header has the title, the
// repository and its host as chips and how many are open, with Another repository (This project, recent, Choose
// repository…) and a ··· menu for Refresh, the filter and the account. Under it, three stat tiles (waiting for you, how
// many of those ask you; testing now; new commits to test again), then the list, or §4.2's empty state in its place.
const props = defineProps<{ state: EmptyState }>();
const { t } = useI18n();
const ht = useHostText();
const store = useReviewStore();

const others = computed(() => store.recent.filter((repo) => !sameRepo(repo, store.projectRepo)));
/** Several hosts signed in: a recent repository names its host, as acme/shop can be on GitHub and GitLab (hunt 6, 19). */
const manyHosts = computed(() => new Set(store.accounts.map((account) => account.host)).size > 1);
// Why Refresh is off (UI clarity, pass 2), the first reason that holds: its tooltip says so.
const refreshWhy = computed(() => {
  if (store.repository === null) return t('review.why.noRepository');
  return store.loadingPulls ? t('review.why.loadingPulls') : undefined;
});
const listed = computed(() => props.state === 'noSelection' || props.state === 'noPulls');
/** "Another repository" only while one is in use: with none yet, or on an error page, the picker chooses one. */
const inUse = computed(() => listed.value && store.repository !== null);
const loading = computed(() => props.state === 'noPulls' && store.loadingPulls);

/** Whether the header shows the repository's facts. */
const counted = computed(() => listed.value && !loading.value && store.repository !== null);
/** The stat tiles' counts, over the repository's open pull requests whatever the filter (hunt 6, 4). */
const stats = computed(() => pullStats(store.allPulls));
</script>

<template>
  <div class="page-panel flex flex-col gap-5 pt-7 pb-14" data-testid="review.pulls">
    <CommonPageHeader
      :menu-label="ht('review.pulls.menu')"
      class="items-center"
      data-testid="review.pulls.header"
    >
      <template #title>
        <span class="text-[calc(var(--suite-ui-font-size)*22/14)]">{{ ht('review.pulls.title') }}</span>
      </template>
      <template v-if="counted && store.repository" #status>
        <div
          class="text-text-2 mt-1 flex flex-wrap items-center gap-2 text-sm"
          data-testid="review.pulls.status"
        >
          <GitBranch class="text-text-3 size-3.5 shrink-0" aria-hidden="true" />
          <CommonChip mono translate="no">{{ repoSlug(store.repository) }}</CommonChip>
          <CommonChip>{{ ht('review.pulls.host') }}</CommonChip>
          <span>{{ ht(`review.pulls.count.${store.filter}`, { n: store.pulls.length }) }}</span>
        </div>
      </template>
      <template #actions>
        <CommonDropdownMenu>
          <CommonDropdownMenuTrigger as-child>
            <CommonButton variant="outline" data-testid="review.repo.picker">
              <Folder aria-hidden="true" />
              {{ inUse ? t('review.repo.another') : t('review.repo.none') }}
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
              >
                <span class="min-w-0 flex-1 truncate">{{ repoSlug(repo) }}</span>
                <span v-if="manyHosts" class="text-text-3 shrink-0 text-xs" translate="no">{{
                  repo.host
                }}</span>
              </CommonDropdownMenuItem>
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
    <CommonLoadingRows
      v-if="loading"
      :label="ht('review.pulls.loading')"
      :rows="3"
      :waiting-for="ht('review.pulls.stillLoading')"
      data-testid="review.pulls.loading"
    />
    <template v-else-if="state === 'noSelection'">
      <div class="grid gap-4 sm:grid-cols-3" data-testid="review.pulls.stats">
        <CommonStatTile
          :value="stats.waiting"
          :label="t('review.pulls.stat.waiting')"
          data-testid="review.pulls.stat.waiting"
        >
          <template #icon><Clock aria-hidden="true" /></template>
          <CommonBadge v-if="stats.asks > 0" tone="warning">{{
            t('review.pulls.stat.asks', { n: stats.asks }, stats.asks)
          }}</CommonBadge>
        </CommonStatTile>
        <CommonStatTile
          :value="stats.testing"
          :label="t('review.pulls.stat.testing')"
          tone="success"
          data-testid="review.pulls.stat.testing"
        >
          <template #icon><ClipboardCheck aria-hidden="true" /></template>
        </CommonStatTile>
        <CommonStatTile
          :value="stats.retest"
          :label="t('review.pulls.stat.retest')"
          tone="warning"
          data-testid="review.pulls.stat.retest"
        >
          <template #icon><RotateCw aria-hidden="true" /></template>
        </CommonStatTile>
      </div>
      <PullList />
    </template>
    <EmptyView v-else :state="state" />
  </div>
</template>
