<script setup lang="ts">
import type { PullSummary } from '@suite/contracts';
import { X } from '@lucide/vue';
import { CommonButton } from '@suite/ui-kit';
import { useVirtualList } from '@vueuse/core';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { homeAge, useNow } from '#app/shell/components/home/age';
import StatusPill from '#app/shared/components/StatusPill.vue';
import { useActiveOptionInView } from '#app/shared/composables/listbox';
import { useHostText } from '../composables/nouns';
import { pullPills } from '../composables/model';
import { useReviewStore } from '../stores/review';
import { useSessionStore } from '../stores/session';

// The pull request list (review design §4.1): a virtualised listbox of number, title, author (or fork · author), age
// and soft pills. ↑/↓ move, ↵ opens, and typing filters by title or number (Backspace and Esc undo it).
const ROW_HEIGHT = 52;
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
const active = shallowRef<number | null>(null);
watch(
  shown,
  (list) => {
    if (!list.some((pull) => pull.number === active.value)) active.value = list[0]?.number ?? null;
  },
  { immediate: true },
);
watch(
  () => store.selected,
  (number) => {
    if (number !== null) active.value = number;
  },
  { immediate: true },
);

const optionId = (number: number): string => `review-pull-${number}`;
/** A row's secondary text: a step stronger on the selected row's tinted background, where text-3 is too faint. */
const secondary = (number: number): string => (number === store.selected ? 'text-text-2' : 'text-text-3');
const { list, containerProps, wrapperProps, scrollTo } = useVirtualList(shown, {
  itemHeight: ROW_HEIGHT,
  overscan: 8,
});
const { pointerMoved } = useActiveOptionInView(containerProps.ref, () =>
  active.value === null ? undefined : optionId(active.value),
);

function move(by: number): void {
  const index = shown.value.findIndex((pull) => pull.number === active.value);
  const next = shown.value[Math.min(shown.value.length - 1, Math.max(0, index + by))];
  if (!next) return;
  active.value = next.number;
  scrollTo(shown.value.indexOf(next));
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
const byline = (pull: PullSummary): string =>
  pull.fork
    ? t('review.pull.fork', { author: pull.author.login, age: age(pull.updatedAt) })
    : t('review.pull.byline', { author: pull.author.login, age: age(pull.updatedAt) });
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col">
    <div
      v-if="query !== ''"
      class="text-text-2 flex shrink-0 items-center gap-1 px-3 pb-1 text-xs"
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
      v-bind="containerProps"
      class="focus-visible:ring-ring min-h-0 flex-1 overflow-auto px-1.5 pb-2 outline-none focus-visible:ring-2"
      role="listbox"
      tabindex="0"
      :aria-label="ht('review.pulls.label')"
      :aria-activedescendant="active === null ? undefined : optionId(active)"
      data-testid="review.pulls.list"
      @keydown="onKeydown"
    >
      <div v-bind="wrapperProps">
        <div
          v-for="{ data: pull } in list"
          :id="optionId(pull.number)"
          :key="pull.number"
          role="option"
          :aria-selected="pull.number === store.selected"
          class="relative flex cursor-default flex-col justify-center gap-0.5 rounded-[var(--suite-radius-control)] pr-2 pl-3"
          :class="
            pull.number === store.selected ? 'bg-accent-soft' : pull.number === active ? 'bg-surface-3' : ''
          "
          :style="{ height: `${ROW_HEIGHT}px` }"
          :data-testid="`review.pulls.item.${pull.number}`"
          @mousemove="(event) => pointerMoved(event) && (active = pull.number)"
          @click="choose(pull)"
        >
          <span
            v-if="pull.number === store.selected"
            class="bg-selection-bar absolute inset-y-1.5 left-0 w-[2px] rounded-[2px]"
            aria-hidden="true"
          />
          <div class="flex min-w-0 items-baseline gap-1.5 text-sm">
            <span class="shrink-0 font-mono text-xs" :class="secondary(pull.number)">{{
              ht('review.pull.number', { n: pull.number })
            }}</span>
            <span class="text-text truncate">{{ pull.title }}</span>
          </div>
          <div class="flex min-w-0 items-center gap-1.5 text-xs">
            <span class="truncate" :class="secondary(pull.number)">{{ byline(pull) }}</span>
            <StatusPill
              v-for="pill in pullPills(pull)"
              :key="pill.key"
              :tone="pill.tone"
              :label="t(`review.pull.pill.${pill.key}`)"
            />
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
