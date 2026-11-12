<script setup lang="ts">
import type { PullSummary } from '@suite/contracts';
import { X } from '@lucide/vue';
import { CommonButton } from '@suite/ui-kit';
import { computed, shallowRef, useTemplateRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { homeAge, useNow } from '#app/shell/components/home/age';
import { useActiveOptionInView } from '#app/shared/composables/listbox';
import { useHostText } from '../composables/nouns';
import { groupPulls, pullRow } from '../composables/model';
import { useReviewStore } from '../stores/review';
import { useSessionStore } from '../stores/session';

// The pull request list (UI design pass, board AirList; review design §4.1): a listbox in two groups, "Waiting for
// you" and "Everything else", each row its number, title, author (or author, from a fork), age and why it is where it
// is, with its one action word on the right. ↑/↓ move, ↵ opens, and typing filters by title or number (Backspace and
// Esc undo it). A row, clicked or opened, opens the pull request's page.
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

/** Author (or author, from a fork) and age, then why the row is where it is. */
function byline(pull: PullSummary): string {
  const params = { author: pull.author.login, age: age(pull.updatedAt) };
  const line = pull.fork ? t('review.pull.fork', params) : t('review.pull.byline', params);
  const { reason } = pullRow(pull);
  return reason === null
    ? line
    : t('review.pull.withReason', { byline: line, reason: t(`review.pull.reason.${reason}`) });
}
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
      class="focus-visible:ring-ring flex flex-col gap-8 rounded-[var(--suite-radius-control)] outline-none focus-visible:ring-2"
      role="listbox"
      tabindex="0"
      :aria-label="ht('review.pulls.label')"
      :aria-activedescendant="active === null ? undefined : optionId(active)"
      data-testid="review.pulls.list"
      @keydown="onKeydown"
    >
      <div
        v-for="group in groups"
        :key="group.id"
        role="group"
        :aria-labelledby="`review-pulls-${group.id}`"
        class="flex flex-col"
        :data-testid="`review.pulls.group.${group.id}`"
      >
        <span
          :id="`review-pulls-${group.id}`"
          role="presentation"
          class="text-text-3 mb-1.5 text-xs font-medium"
          >{{ t(`review.pulls.group.${group.id}`) }}</span
        >
        <div
          v-for="pull in group.pulls"
          :id="optionId(pull.number)"
          :key="pull.number"
          role="option"
          :aria-selected="pull.number === active"
          class="border-line-faint -mx-3 flex cursor-default items-center gap-4 rounded-[var(--suite-radius-control)] border-b px-3 py-3.5"
          :class="pull.number === active ? 'bg-surface-3' : ''"
          :data-testid="`review.pulls.item.${pull.number}`"
          @mousemove="(event) => pointerMoved(event) && (active = pull.number)"
          @click="choose(pull)"
        >
          <span class="flex min-w-0 flex-1 flex-col">
            <span class="truncate font-medium" :class="pull.draft ? 'text-text-2' : 'text-text'">
              <span class="text-text-3 font-normal tabular-nums">{{
                ht('review.pull.number', { n: pull.number })
              }}</span>
              {{ pull.title }}
            </span>
            <span class="truncate text-xs" :class="pull.draft ? 'text-text-3' : 'text-text-2'">{{
              byline(pull)
            }}</span>
          </span>
          <span
            v-if="pullRow(pull).action"
            class="shrink-0 text-xs font-medium"
            :class="group.id === 'waiting' ? 'text-text' : 'text-text-2'"
            :data-testid="`review.pulls.item.${pull.number}.action`"
            >{{ t(`review.pull.action.${pullRow(pull).action}`) }}</span
          >
        </div>
      </div>
    </div>
  </div>
</template>
