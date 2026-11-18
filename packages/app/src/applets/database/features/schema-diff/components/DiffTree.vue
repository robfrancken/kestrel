<script setup lang="ts">
import type { DiffItem } from '@suite/contracts';
import { CommonButton, CommonInput } from '@suite/ui-kit';
import { useVirtualizer } from '@tanstack/vue-virtual';
import { computed, shallowRef, useId } from 'vue';
import { useI18n } from 'vue-i18n';

import { checkState, groupOf, treeRows, type TreeRow } from '../composables/tree-model';
import DiffTreeRow from './DiffTreeRow.vue';

// The diff tree (WP 5.12 §2.7): every difference, grouped by kind, a table's parts under it, virtualised. One tab stop:
// the arrows move, Space checks the row, Shift+Space its whole group, Enter shows its definitions.
const props = defineProps<{
  items: DiffItem[];
  checked: Set<string>;
  focusedId: string | null;
  filter: string;
}>();
/** Row ids are per tree, so two diff tabs on screen (WP 5.14) never share one. */
const prefix = useId();
const rowId = (id: string): string => `${prefix}-row-${encodeURIComponent(id)}`;
const emit = defineEmits<{
  /** Toggles what a row covers, from the selection as it is when the event lands. */
  toggle: [TreeRow];
  check: [Set<string>];
  focus: [string];
  open: [];
  'update:filter': [string];
}>();
const { t } = useI18n();

const ROW_HEIGHT = 28;
const rows = computed(() => treeRows(props.items, props.filter));
const scroller = shallowRef<HTMLElement | null>(null);
const virtualizer = useVirtualizer<HTMLElement, HTMLElement>(
  computed(() => ({
    count: rows.value.length,
    getScrollElement: () => scroller.value,
    estimateSize: () => ROW_HEIGHT,
    overscan: 12,
    initialRect: { width: 320, height: 600 },
  })),
);
const focusedIndex = computed(() => rows.value.findIndex((r) => r.id === props.focusedId));

function moveTo(index: number): void {
  const row = rows.value[Math.max(0, Math.min(rows.value.length - 1, index))];
  if (!row) return;
  emit('focus', row.id);
  virtualizer.value.scrollToIndex(rows.value.indexOf(row), { align: 'auto' });
}

const toggle = (row: TreeRow | undefined) => row && emit('toggle', row);

function onKeydown(event: KeyboardEvent): void {
  const current = rows.value[focusedIndex.value];
  switch (event.key) {
    case 'ArrowDown':
      moveTo(focusedIndex.value + 1);
      break;
    case 'ArrowUp':
      moveTo(focusedIndex.value - 1);
      break;
    case 'Home':
      moveTo(0);
      break;
    case 'End':
      moveTo(rows.value.length - 1);
      break;
    case ' ':
      toggle(event.shiftKey && current ? groupOf(rows.value, current.id) : current);
      break;
    case 'Enter':
      if (current?.item) emit('open');
      break;
    default:
      return;
  }
  event.preventDefault();
}

const selectAll = () => emit('check', new Set(props.items.map((i) => i.id)));
</script>

<template>
  <div class="flex h-full min-h-0 flex-col">
    <div class="flex items-center gap-1 border-b p-1.5">
      <CommonInput
        :model-value="filter"
        :placeholder="t('schemaDiff.tree.filter')"
        :aria-label="t('schemaDiff.tree.filter')"
        class="h-7 text-sm"
        data-testid="schemaDiff.tree.filter"
        @update:model-value="(v) => emit('update:filter', String(v))"
      />
      <CommonButton variant="ghost" size="sm" data-testid="schemaDiff.tree.selectAll" @click="selectAll">
        {{ t('schemaDiff.tree.selectAll') }}
      </CommonButton>
      <CommonButton
        variant="ghost"
        size="sm"
        data-testid="schemaDiff.tree.selectNone"
        @click="emit('check', new Set())"
      >
        {{ t('schemaDiff.tree.selectNone') }}
      </CommonButton>
    </div>
    <p
      v-if="rows.length === 0 && filter.trim() !== ''"
      class="text-text-2 flex flex-wrap items-center gap-2 p-3 text-sm"
      data-testid="schemaDiff.tree.noMatch"
    >
      {{ t('schemaDiff.tree.noMatch') }}
      <CommonButton
        size="xs"
        variant="outline"
        data-testid="schemaDiff.tree.clearFilter"
        @click="emit('update:filter', '')"
        >{{ t('schemaDiff.tree.clearFilter') }}</CommonButton
      >
    </p>
    <p v-else-if="rows.length === 0" class="text-text-2 p-3 text-sm" data-testid="schemaDiff.tree.same">
      {{ t('schemaDiff.tree.same') }}
    </p>
    <div
      ref="scroller"
      role="tree"
      tabindex="0"
      aria-multiselectable="true"
      :aria-label="t('schemaDiff.tree.label')"
      :aria-activedescendant="focusedId === null ? undefined : rowId(focusedId)"
      class="focus-visible:ring-accent-ring min-h-0 flex-1 overflow-auto outline-none focus-visible:ring-2 focus-visible:ring-inset"
      data-testid="schemaDiff.tree"
      @keydown="onKeydown"
      @focus="focusedIndex < 0 && moveTo(0)"
    >
      <div class="relative w-full" :style="{ height: `${virtualizer.getTotalSize()}px` }">
        <div
          v-for="v in virtualizer.getVirtualItems()"
          :key="rows[v.index]?.id ?? v.index"
          role="none"
          class="absolute top-0 left-0 w-full"
          :style="{ transform: `translateY(${v.start}px)` }"
        >
          <DiffTreeRow
            v-if="rows[v.index]"
            :row="rows[v.index]!"
            :dom-id="rowId(rows[v.index]!.id)"
            :check="checkState(rows[v.index]!, checked)"
            :focused="rows[v.index]!.id === focusedId"
            @toggle="toggle(rows[v.index])"
            @focus="emit('focus', rows[v.index]!.id)"
          />
        </div>
      </div>
    </div>
  </div>
</template>
