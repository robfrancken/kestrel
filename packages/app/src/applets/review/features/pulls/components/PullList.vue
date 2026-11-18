<script setup lang="ts">
import type { PullSummary } from '@suite/contracts';
import { ChevronRight, Play, RotateCw, X } from '@lucide/vue';
import {
  CommonAvatar,
  CommonAvatarFallback,
  CommonBadge,
  CommonButton,
  CommonCard,
  CommonChip,
  CommonListRow,
} from '@suite/ui-kit';
import { computed, onMounted, shallowRef, useTemplateRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { homeAge, useNow } from '#app/shell/components/home/age';
import { useActiveOptionInView } from '#app/shared/composables/listbox';
import { takeFocusIfLost } from '#app/shared/focus';
import { useHostText } from '../composables/nouns';
import { groupPulls, pullRow } from '../composables/model';
import { useReviewStore } from '../stores/review';
import { useSessionStore } from '../stores/session';

// The pull request list (UI design pass v2, board AirList; review design §4.1): a listbox in two list cards, "Waiting
// for you" and "Everything else" with their counts, each row the pull request's number and title, then the
// author, the branch (from a fork, marked so), the age and a badge saying why it is where it is, with its one action on
// the right (drawn as a button; the row itself opens it). ↑/↓ move, ↵ opens, and typing filters by title or number (Backspace and
// Esc undo it). A row, clicked or opened, opens the pull request's page. The list takes focus as it shows when nothing
// holds focus: it replaced the control that chose its repository (the keyboard hunt of 2026-11-18).
const { t } = useI18n();
const ht = useHostText();
const store = useReviewStore();
const sessions = useSessionStore();
const now = useNow();

const query = shallowRef('');
const shown = computed(() => {
  const text = query.value.trim().toLowerCase().replace(/^#/, '');
  if (text === '') return store.pulls;
  return store.pulls.filter(
    (pull) => String(pull.number).startsWith(text) || pull.title.toLowerCase().includes(text),
  );
});
const groups = computed(() => {
  const { waiting, other } = groupPulls(shown.value);
  return [
    { id: 'waiting', pulls: waiting },
    { id: 'other', pulls: other },
  ].filter((group) => group.pulls.length > 0);
});
/** The rows in the order ↑/↓ walk them: the groups', one after the other. */
const ordered = computed(() => groups.value.flatMap((group) => group.pulls));

const active = shallowRef<number | null>(null);
watch(
  ordered,
  (list) => {
    if (!list.some((pull) => pull.number === active.value)) active.value = list[0]?.number ?? null;
  },
  { immediate: true },
);

const optionId = (number: number): string => `review-pull-${number}`;
const list = useTemplateRef<HTMLElement>('list');
onMounted(() => takeFocusIfLost(list.value));
const { pointerMoved } = useActiveOptionInView(list, () =>
  active.value === null ? undefined : optionId(active.value),
);

function move(by: number): void {
  const index = ordered.value.findIndex((pull) => pull.number === active.value);
  const next = ordered.value[Math.min(ordered.value.length - 1, Math.max(0, index + by))];
  if (next) active.value = next.number;
}

function onKeydown(event: KeyboardEvent): void {
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') move(event.key === 'ArrowDown' ? 1 : -1);
  else if (event.key === 'Home' || event.key === 'End') move(event.key === 'Home' ? -Infinity : Infinity);
  else if (event.key === 'Enter' && active.value !== null) void sessions.open(active.value);
  else if (event.key === 'Escape' && query.value !== '') query.value = '';
  else if (event.key === 'Backspace' && query.value !== '') query.value = query.value.slice(0, -1);
  else if (event.key.length === 1 && event.key !== ' ') query.value += event.key;
  else return;
  event.preventDefault();
}

function choose(pull: PullSummary): void {
  active.value = pull.number;
  void sessions.open(pull.number);
}

const age = (iso: string): string =>
  homeAge(iso, now.value, 'short', {
    now: t('shell.home.age.now'),
    yesterday: t('shell.home.age.yesterday'),
  });

/** Each reason's badge tone: what asks for the tester is amber, a session under way blue. */
const REASON_TONE = {
  requested: 'warning',
  testing: 'info',
  newCommits: 'warning',
  approved: 'success',
  changesRequested: 'danger',
  commented: 'neutral',
  draft: 'neutral',
  mine: 'neutral',
} as const;
/** Each action's icon on its button; Continue is the main one, so it has none. */
const ACTION_ICON = { start: Play, testAgain: RotateCw, continue: null, open: null } as const;
/** The author's initials, for the avatar: the login is the name the host gives. */
const initials = (login: string): string => login.slice(0, 2).toUpperCase();
</script>

<template>
  <div class="flex flex-col gap-2">
    <div
      v-if="query !== ''"
      class="text-text-2 flex items-center gap-1 text-sm"
      data-testid="review.pulls.query"
    >
      <span class="min-w-0 flex-1 truncate">{{ t('review.pulls.query', { query, n: shown.length }) }}</span>
      <CommonButton
        variant="ghost"
        size="icon-xs"
        class="text-text-3"
        :aria-label="t('review.pulls.clearQuery')"
        :title="t('review.pulls.clearQuery')"
        data-testid="review.pulls.query.clear"
        @click="query = ''"
      >
        <X class="size-3.5" aria-hidden="true" />
      </CommonButton>
    </div>
    <div
      ref="list"
      class="focus-visible:ring-ring flex flex-col gap-4 rounded-[14px] outline-none focus-visible:ring-2"
      role="listbox"
      tabindex="0"
      :aria-label="ht('review.pulls.label')"
      :aria-activedescendant="active === null ? undefined : optionId(active)"
      data-testid="review.pulls.list"
      @keydown="onKeydown"
    >
      <CommonCard
        v-for="group in groups"
        :key="group.id"
        role="group"
        :aria-labelledby="`review-pulls-${group.id}`"
        class="gap-0 px-1.5 py-3"
        :data-testid="`review.pulls.group.${group.id}`"
      >
        <span
          :id="`review-pulls-${group.id}`"
          role="presentation"
          class="text-text px-3 pt-1 pb-1.5 text-sm font-semibold"
          >{{ t(`review.pulls.group.${group.id}`)
          }}<span class="text-text-3 ml-1.5 font-normal">{{ group.pulls.length }}</span></span
        >
        <CommonListRow
          v-for="pull in group.pulls"
          :id="optionId(pull.number)"
          :key="pull.number"
          role="option"
          :aria-selected="pull.number === active"
          class="cursor-default"
          :class="pull.number === active ? 'bg-accent-soft' : ''"
          :data-testid="`review.pulls.item.${pull.number}`"
          @mousemove="(event: MouseEvent) => pointerMoved(event) && (active = pull.number)"
          @click="choose(pull)"
        >
          <template #title>
            <!-- Its whole title on hover, where the row truncates it (the hunt of 2026-11-19, at 800 wide). -->
            <span :class="pull.draft ? 'text-text-2' : 'text-text'" :title="pull.title"
              ><span class="text-text-3 font-normal tabular-nums">{{
                ht('review.pull.number', { n: pull.number })
              }}</span>
              {{ pull.title }}</span
            >
          </template>
          <template #meta>
            <span class="text-text-2 flex items-center gap-1.5 text-xs">
              <CommonAvatar class="size-[18px] shrink-0" aria-hidden="true">
                <CommonAvatarFallback class="bg-info text-background text-[8px] font-semibold">{{
                  initials(pull.author.login)
                }}</CommonAvatarFallback>
              </CommonAvatar>
              <span class="font-mono" translate="no">{{ pull.author.login }}</span>
            </span>
            <CommonChip mono translate="no" :title="pull.fork ? t('review.pull.fromFork') : pull.headRef">{{
              pull.fork ? t('review.pull.forkBranch', { branch: pull.headRef }) : pull.headRef
            }}</CommonChip>
            <span class="text-text-3 text-xs">{{ age(pull.updatedAt) }}</span>
            <CommonBadge
              v-if="pullRow(pull).reason"
              :tone="REASON_TONE[pullRow(pull).reason ?? 'mine']"
              :title="t(`review.pull.reason.${pullRow(pull).reason}`)"
              :data-testid="`review.pulls.item.${pull.number}.reason`"
              >{{ t(`review.pull.badge.${pullRow(pull).reason}`) }}</CommonBadge
            >
          </template>
          <template #trailing>
            <span
              v-if="pullRow(pull).action && pullRow(pull).action !== 'open'"
              class="inline-flex h-8 items-center gap-1.5 rounded-[9px] px-3 text-[calc(var(--suite-ui-font-size)*13/14)] font-medium [&>svg]:size-3.5"
              :class="
                pullRow(pull).action === 'continue'
                  ? 'bg-primary text-primary-foreground'
                  : 'bg-background text-text shadow-[0_0_0_1px_var(--border)]'
              "
              :data-testid="`review.pulls.item.${pull.number}.action`"
            >
              <component
                :is="ACTION_ICON[pullRow(pull).action ?? 'open']"
                v-if="ACTION_ICON[pullRow(pull).action ?? 'open']"
                aria-hidden="true"
              />{{ t(`review.pull.action.${pullRow(pull).action}`) }}</span
            >
            <template v-else>
              <span
                v-if="pullRow(pull).action === 'open'"
                class="sr-only"
                :data-testid="`review.pulls.item.${pull.number}.action`"
                >{{ t('review.pull.action.open') }}</span
              >
              <ChevronRight class="text-text-3 size-4" aria-hidden="true" />
            </template>
          </template>
        </CommonListRow>
      </CommonCard>
    </div>
  </div>
</template>
