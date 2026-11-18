<script setup lang="ts">
import type { ObjectRef, ServerLock } from '@suite/contracts';
import { CommonCheckbox, CommonLabel } from '@suite/ui-kit';
import { useVirtualizer } from '@tanstack/vue-virtual';
import { computed, useId, useTemplateRef } from 'vue';
import { useI18n } from 'vue-i18n';

import EmptyState from '#app/shared/components/EmptyState.vue';
import { visibleControls } from '#app/shared/controls';
import { useSidebarRowHeight } from '#app/shared/row-height';

// The Locks view (WP 5.10 plan §2.9): the server's locks, virtualised (up to LOCKS_MAX), with "Only waiting". UI-15
// (board NebActivity): each lock reads in words, "Holds RowExclusiveLock" or, in amber, "Waiting for ShareLock". A lock's
// session selects that session in the Sessions view; its relation reveals the table in the explorer.

const props = defineProps<{ locks: ServerLock[]; onlyWaiting: boolean; canReveal: boolean }>();
/** Per list, so two activity tabs on screen (WP 5.14) never share an id. */
const onlyWaitingId = `${useId()}-only-waiting`;
const emit = defineEmits<{
  'update:onlyWaiting': [value: boolean];
  session: [id: string];
  reveal: [ref: ObjectRef];
}>();
const { t } = useI18n();
const rowHeight = useSidebarRowHeight();
const COLUMNS = 'grid-cols-[7rem_minmax(14rem,1.5fr)_9rem_minmax(12rem,1.5fr)]';

const shown = computed(() => (props.onlyWaiting ? props.locks.filter((lock) => !lock.granted) : props.locks));
const scroller = useTemplateRef<HTMLElement>('scroller');
const virtualizer = useVirtualizer<HTMLElement, HTMLElement>(
  computed(() => ({
    count: shown.value.length,
    getScrollElement: () => scroller.value,
    estimateSize: () => rowHeight.value,
    paddingStart: rowHeight.value,
    overscan: 12,
    initialRect: { width: 900, height: 400 },
  })),
);

const visible = computed(() =>
  virtualizer.value.getVirtualItems().flatMap((item) => {
    const lock = shown.value[item.index];
    return lock ? [{ lock, start: item.start, index: item.index }] : [];
  }),
);

const relationName = (ref: ObjectRef): string =>
  visibleControls(ref.schema === null ? ref.name : `${ref.schema}.${ref.name}`);
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col">
    <div class="flex items-center gap-2 px-3 py-2">
      <CommonCheckbox
        :id="onlyWaitingId"
        :model-value="onlyWaiting"
        data-testid="serverActivity.locks.onlyWaiting"
        @update:model-value="(value) => emit('update:onlyWaiting', value === true)"
      />
      <CommonLabel :for="onlyWaitingId">{{ t('serverActivity.locks.onlyWaiting') }}</CommonLabel>
    </div>
    <EmptyState
      v-if="shown.length === 0 && onlyWaiting"
      :title="t('serverActivity.empty.noWaiting')"
      :clear="() => emit('update:onlyWaiting', false)"
      data-testid="serverActivity.locks.noWaiting"
    />
    <EmptyState
      v-else-if="shown.length === 0"
      :title="t('serverActivity.empty.locks')"
      :action="{ label: t('serverActivity.toolbar.refresh'), commandId: 'serverActivity.refresh' }"
    />
    <div
      v-else
      ref="scroller"
      role="table"
      tabindex="0"
      class="focus-visible:ring-ring min-h-0 flex-1 overflow-auto text-sm outline-none focus-visible:ring-1 focus-visible:ring-inset"
      :aria-label="t('serverActivity.locks.label')"
      :aria-rowcount="shown.length + 1"
      data-testid="serverActivity.locks.list"
    >
      <div
        role="rowgroup"
        class="relative min-w-[48rem]"
        :style="{ height: `${virtualizer.getTotalSize()}px` }"
      >
        <div
          role="row"
          aria-rowindex="1"
          class="border-line text-text-3 bg-background sticky top-0 z-10 grid items-center gap-2 border-b px-3 text-xs"
          :class="COLUMNS"
          :style="{ height: `${rowHeight}px` }"
        >
          <span role="columnheader">{{ t('serverActivity.locks.column.session') }}</span>
          <span role="columnheader">{{ t('serverActivity.locks.column.lock') }}</span>
          <span role="columnheader">{{ t('serverActivity.locks.column.type') }}</span>
          <span role="columnheader">{{ t('serverActivity.locks.column.relation') }}</span>
        </div>
        <div
          v-for="{ lock, start, index } in visible"
          :key="index"
          role="row"
          :aria-rowindex="index + 2"
          class="text-text-2 absolute top-0 left-0 grid w-full items-center gap-2 px-3"
          :class="COLUMNS"
          :style="{ height: `${rowHeight}px`, transform: `translateY(${start}px)` }"
          data-testid="serverActivity.locks.row"
        >
          <span role="cell">
            <button
              type="button"
              class="text-text focus-visible:ring-ring rounded-sm font-mono underline-offset-2 outline-none hover:underline focus-visible:ring-1"
              data-testid="serverActivity.locks.session"
              @click="emit('session', lock.processId)"
            >
              {{ visibleControls(lock.processId) }}
            </button>
          </span>
          <span
            role="cell"
            class="truncate"
            :class="lock.granted ? 'text-text-2' : 'text-warning'"
            :data-granted="lock.granted ? 'true' : 'false'"
            >{{
              t(lock.granted ? 'serverActivity.locks.holds' : 'serverActivity.locks.waitsFor', {
                mode: visibleControls(lock.mode),
              })
            }}</span
          >
          <span role="cell" class="text-text-3 truncate">{{ visibleControls(lock.lockType) }}</span>
          <span role="cell" class="truncate">
            <button
              v-if="lock.relation && canReveal"
              type="button"
              class="text-text focus-visible:ring-ring truncate rounded-sm underline-offset-2 outline-none hover:underline focus-visible:ring-1"
              data-testid="serverActivity.locks.relation"
              @click="lock.relation && emit('reveal', lock.relation)"
            >
              {{ relationName(lock.relation) }}
            </button>
            <template v-else-if="lock.relation">{{ relationName(lock.relation) }}</template>
            <template v-else>{{ t('serverActivity.locks.noRelation') }}</template>
          </span>
        </div>
      </div>
    </div>
  </div>
</template>
