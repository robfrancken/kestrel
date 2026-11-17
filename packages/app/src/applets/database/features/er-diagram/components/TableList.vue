<script setup lang="ts">
import { CommonButton, CommonInput } from '@suite/ui-kit';
import { useVirtualizer } from '@tanstack/vue-virtual';
import { computed, onBeforeUnmount, onMounted, shallowRef, useId, useTemplateRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { tableLabel, testKey } from '../composables/labels';
import type { DiagramSession } from '../composables/session';

// The diagram's tables as a list (WP 5.8 plan §2.7): "search to focus a table", and the way to reach any table without
// the canvas. A combobox: focus stays in the search field, ↑ ↓ move the highlight (aria-activedescendant), and Enter
// focuses the table on the canvas and brings it into view. Virtualised.
const props = defineProps<{ session: DiagramSession }>();
const { t } = useI18n();
const prefix = useId();

// Find focuses this diagram's search, through its session: another diagram can be on screen (WP 5.14).
const searchBox = useTemplateRef<HTMLElement>('searchBox');
onMounted(() => props.session.attachSearch(() => searchBox.value?.querySelector('input')?.focus()));
onBeforeUnmount(() => props.session.attachSearch(null));

const ROW_HEIGHT = 28;
// At most DIAGRAM_MAX_TABLES names, filtered here: no request, so no debounce (03 §12 debounces RPC-backed search).
const filter = shallowRef('');

const items = computed(() => {
  const needle = filter.value.trim().toLowerCase();
  return (props.session.model.value?.tables ?? [])
    .map((table) => ({ table, label: tableLabel(table) }))
    .filter((item) => needle === '' || item.label.toLowerCase().includes(needle));
});
const active = shallowRef(0);
watch(items, () => (active.value = 0));
const optionId = (i: number) => `${prefix}-t${i}`;

const scroller = shallowRef<HTMLElement | null>(null);
const virtualizer = useVirtualizer<HTMLElement, HTMLElement>(
  computed(() => ({
    count: items.value.length,
    getScrollElement: () => scroller.value,
    estimateSize: () => ROW_HEIGHT,
    overscan: 12,
    initialRect: { width: 240, height: 600 },
  })),
);

function moveTo(index: number): void {
  if (items.value.length === 0) return;
  active.value = Math.max(0, Math.min(items.value.length - 1, index));
  virtualizer.value.scrollToIndex(active.value, { align: 'auto' });
}

function choose(index: number): void {
  const item = items.value[index];
  if (!item) return;
  active.value = index;
  props.session.focus(item.table.key);
  props.session.view?.reveal(item.table.key);
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'ArrowDown') moveTo(active.value + 1);
  else if (event.key === 'ArrowUp') moveTo(active.value - 1);
  else if (event.key === 'Home' && event.ctrlKey) moveTo(0);
  else if (event.key === 'End' && event.ctrlKey) moveTo(items.value.length - 1);
  else if (event.key === 'Enter') choose(active.value);
  else if (event.key === 'Escape' && filter.value !== '') filter.value = '';
  else return;
  event.preventDefault();
}
</script>

<template>
  <div class="flex h-full min-h-0 flex-col" data-testid="erDiagram.list">
    <div ref="searchBox" class="border-b p-2">
      <CommonInput
        v-model="filter"
        role="combobox"
        :aria-label="t('erDiagram.list.search')"
        :placeholder="t('erDiagram.list.search')"
        aria-autocomplete="list"
        :aria-controls="`${prefix}-list`"
        aria-expanded="true"
        :aria-activedescendant="items.length > 0 ? optionId(active) : undefined"
        class="h-7 text-ellipsis"
        data-testid="erDiagram.list.search"
        @keydown="onKeydown"
      />
    </div>
    <p
      v-if="items.length === 0"
      class="text-text-2 flex flex-wrap items-center gap-2 p-3 text-xs"
      data-testid="erDiagram.list.none"
    >
      {{ t('erDiagram.list.none') }}
      <CommonButton
        size="xs"
        variant="outline"
        data-testid="erDiagram.list.clearSearch"
        @click="filter = ''"
        >{{ t('erDiagram.clearSearch') }}</CommonButton
      >
    </p>
    <div ref="scroller" class="min-h-0 flex-1 overflow-auto">
      <div
        :id="`${prefix}-list`"
        role="listbox"
        :aria-label="t('erDiagram.list.label')"
        class="relative"
        :style="{ height: `${virtualizer.getTotalSize()}px` }"
      >
        <div
          v-for="row in virtualizer.getVirtualItems()"
          :id="optionId(row.index)"
          :key="items[row.index]?.table.key"
          role="option"
          :aria-selected="row.index === active"
          class="absolute inset-x-0 flex cursor-default items-center gap-2 truncate px-3 text-[12.5px]"
          :class="[
            row.index === active ? 'bg-accent-soft' : '',
            items[row.index]?.table.key === session.focused.value ? 'font-semibold' : '',
          ]"
          :style="{ top: `${row.start}px`, height: `${ROW_HEIGHT}px` }"
          :data-testid="`erDiagram.list.item.${items[row.index] ? testKey(items[row.index]!.table) : ''}`"
          @mousedown.prevent="choose(row.index)"
        >
          <span class="truncate" translate="no">{{ items[row.index]?.label }}</span>
        </div>
      </div>
    </div>
  </div>
</template>
