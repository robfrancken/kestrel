<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { emptyState } from '../composables/model';
import { useReviewStore } from '../stores/review';
import ChooseRepositoryDialog from './ChooseRepositoryDialog.vue';
import EmptyView from './EmptyView.vue';
import FinishDialog from './FinishDialog.vue';
import PullsPage from './PullsPage.vue';
import SessionPanel from './SessionPanel.vue';
import WithdrawDialog from './WithdrawDialog.vue';

// The applet's whole view (UI design pass, boards AirList and AirSession): lists first, details second. It opens on
// the page of pull requests (or what stands in for them: §4.2's empty states), and an open pull request is a page of
// its own, with a way back. The shell renders a later applet only through its welcome view, so this is that view.
const { t } = useI18n();
const store = useReviewStore();

const empty = computed(() =>
  emptyState({
    signedIn: store.signedIn,
    repository: store.repository,
    pullsError: store.pullsError,
    pullCount: store.pulls.length,
    selected: store.selected,
  }),
);
</script>

<template>
  <div class="flex min-h-0 flex-1 overflow-auto" data-testid="review.view">
    <h1 class="sr-only">{{ t('review.fullTitle') }}</h1>
    <!-- Signed out there is nothing to list or pick yet: the screen is the empty state, without the page's header. -->
    <EmptyView v-if="empty === 'signedOut'" state="signedOut" page />
    <PullsPage v-else-if="empty !== null" :state="empty" />
    <SessionPanel v-else />
    <ChooseRepositoryDialog />
    <FinishDialog />
    <WithdrawDialog />
  </div>
</template>
