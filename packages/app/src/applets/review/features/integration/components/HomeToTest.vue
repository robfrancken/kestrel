<script setup lang="ts">
import { repoSlug, type PullToTest } from '@suite/contracts';
import { GitPullRequest } from '@lucide/vue';
import { useI18n } from 'vue-i18n';

import StatusPill from '#app/shared/components/StatusPill.vue';
import HomeCard from '#app/shell/components/home/HomeCard.vue';
import HomeCards from '#app/shell/components/home/HomeCards.vue';
import { homeAge, useNow } from '#app/shell/components/home/age';
import { useShell } from '#app/shell/use-shell';
import { pullText } from '../composables/verb';
import { REASON_TONES } from '../composables/view';
import { useToTestStore } from '../stores/to-test';

// Home's *Pull requests to test* (review Phase 2 plan §3.8, REVIEW-16): a row card per pull request, its title (GitHub's
// text, shown as text) and reason, then `owner/name #n` and the age. A row opens the pull request's panel through
// review.testPullRequest, which starts nothing.
const props = defineProps<{ navigateAway: () => void }>();
const ctx = useShell();
const { t } = useI18n();
const store = useToTestStore();
const now = useNow();

const key = (item: PullToTest): string => `${repoSlug(item.repository)}#${item.number}`;
/** `owner/name #128`, as the row names it. */
const name = (item: PullToTest): string => `${repoSlug(item.repository)} #${item.number}`;

const age = (item: PullToTest): string =>
  homeAge(item.updatedAt, now.value, 'short', {
    now: t('shell.home.age.now'),
    yesterday: t('shell.home.age.yesterday'),
  });

async function open(item: PullToTest): Promise<void> {
  await ctx.commands
    .execute('review.testPullRequest', { payload: { pr: pullText(item.repository, item.number) } })
    .catch(() => undefined);
  props.navigateAway();
}
</script>

<template>
  <HomeCards>
    <HomeCard
      v-for="item in store.items"
      :key="`${item.repository.host}/${key(item)}`"
      :testid="`review.home.item.${key(item)}`"
      layout="row"
      @click="open(item)"
    >
      <span
        class="border-line bg-surface-3 text-text-2 flex size-[30px] shrink-0 items-center justify-center rounded-sm border"
        aria-hidden="true"
        ><GitPullRequest class="size-3.5"
      /></span>
      <span class="flex min-w-0 flex-1 flex-col gap-px">
        <span class="flex min-w-0 items-center gap-2">
          <span class="truncate font-medium">{{ item.title }}</span>
          <span class="shrink-0" :data-testid="`review.home.item.${key(item)}.reason`">
            <StatusPill :tone="REASON_TONES[item.reason]" :label="t(`review.home.reason.${item.reason}`)" />
          </span>
        </span>
        <span class="text-text-3 flex min-w-0 gap-2 text-[calc(var(--suite-ui-font-size)*11.5/13)]">
          <span class="truncate tabular-nums">{{ name(item) }}</span>
          <span class="ml-auto shrink-0 tabular-nums">{{ age(item) }}</span>
        </span>
      </span>
    </HomeCard>
  </HomeCards>
  <p
    v-if="store.unreachable.length > 0"
    class="text-text-3 mt-2 text-[calc(var(--suite-ui-font-size)*11.5/13)]"
    data-testid="review.home.unreachable"
  >
    {{ t('review.home.unreachable', { hosts: store.unreachable.join(', ') }) }}
  </p>
</template>
