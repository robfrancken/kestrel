<script setup lang="ts">
import { ChevronRight } from '@lucide/vue';
import type { ExplainNode, ExplainPlan, ObjectRef } from '@suite/contracts';
import {
  CommonContextMenu,
  CommonContextMenuContent,
  CommonContextMenuItem,
  CommonContextMenuTrigger,
} from '@suite/ui-kit';
import { useVirtualizer } from '@tanstack/vue-virtual';
import { computed, shallowRef, useId, useTemplateRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { formatCount } from '#app/applets/database/features/query/composables/display';
import {
  costliest,
  flatten,
  formatCost,
  formatMs,
  highlightsByNode,
  measureOf,
  relationName,
  selfTimeMs,
  share,
  type PlanRow,
  type WidthBy,
} from '../model';
import HighlightPill from './HighlightPill.vue';

// The plan as a tree (WP 5.9 plan Task F1b): a virtualised WAI-ARIA treegrid, one row per step with its table, rows,
// loops, time and cost, and a bar for its share of the whole. Focus stays on the grid and aria-activedescendant names
// the current row: ↑ ↓ move, → ← expand and collapse (← on a leaf goes to its parent), Home and End, Enter or Space
// selects, and the context-menu key opens the row's menu. Every step starts expanded. The grid is its own scroll
// element, so the region that scrolls is the one the keyboard focuses.

const props = defineProps<{
  plan: ExplainPlan;
  widthBy: WidthBy;
  selected: string | null;
  canOpenTable: boolean;
}>();
const emit = defineEmits<{
  select: [id: string];
  copyNode: [node: ExplainNode];
  openTable: [ref: ObjectRef];
}>();
const { t } = useI18n();
const prefix = useId();

const ROW = 28;
// The columns keep their widths and the tree scrolls sideways when the area is narrower.
const COLUMNS = 'grid-cols-[minmax(11rem,1fr)_8rem_5rem_6.5rem_4rem_8.5rem_4.5rem_6.5rem]';

const collapsed = shallowRef<ReadonlySet<string>>(new Set());
const cursor = shallowRef<string>(props.selected ?? props.plan.root.id);
watch(
  () => props.plan,
  (plan) => {
    collapsed.value = new Set();
    cursor.value = props.selected ?? plan.root.id;
  },
);

const rows = computed(() => flatten(props.plan.root, collapsed.value));
const indexById = computed(() => new Map(rows.value.map((row, index) => [row.node.id, index])));
const highlights = computed(() => highlightsByNode(props.plan));
const measure = computed(() => measureOf(props.plan, props.widthBy));

const scroller = useTemplateRef<HTMLElement>('scroller');
const virtualizer = useVirtualizer<HTMLElement, HTMLElement>(
  computed(() => ({
    count: rows.value.length,
    getScrollElement: () => scroller.value,
    estimateSize: () => ROW,
    // The header row sits above the rows inside the scroller.
    paddingStart: ROW,
    scrollPaddingStart: ROW,
    overscan: 12,
    initialRect: { width: 800, height: 400 },
  })),
);
const visible = computed(() =>
  virtualizer.value.getVirtualItems().flatMap((item) => {
    const row = rows.value[item.index];
    return row ? [{ row, start: item.start, index: item.index }] : [];
  }),
);

const rowId = (id: string): string => `${prefix}-row-${encodeURIComponent(id)}`;
const cursorRow = computed(() => rows.value[indexById.value.get(cursor.value) ?? -1] ?? null);

function moveTo(index: number): void {
  const row = rows.value[index];
  if (!row) return;
  cursor.value = row.node.id;
  virtualizer.value.scrollToIndex(index, { align: 'auto' });
}

function setCollapsed(id: string, value: boolean): void {
  const next = new Set(collapsed.value);
  if (value) next.add(id);
  else next.delete(id);
  collapsed.value = next;
}

function choose(row: PlanRow): void {
  cursor.value = row.node.id;
  emit('select', row.node.id);
}

function onKeydown(event: KeyboardEvent): void {
  const index = indexById.value.get(cursor.value) ?? 0;
  const row = rows.value[index];
  if (!row) return;
  const open = row.hasChildren && !collapsed.value.has(row.node.id);
  switch (event.key) {
    case 'ArrowDown':
      moveTo(Math.min(rows.value.length - 1, index + 1));
      break;
    case 'ArrowUp':
      moveTo(Math.max(0, index - 1));
      break;
    case 'Home':
      moveTo(0);
      break;
    case 'End':
      moveTo(rows.value.length - 1);
      break;
    case 'ArrowRight':
      if (open) moveTo(index + 1);
      else if (row.hasChildren) setCollapsed(row.node.id, false);
      break;
    case 'ArrowLeft':
      if (open) setCollapsed(row.node.id, true);
      else if (row.parentId !== null) moveTo(indexById.value.get(row.parentId) ?? index);
      break;
    case 'Enter':
    case ' ':
      choose(row);
      break;
    default:
      return;
  }
  event.preventDefault();
}

const dash = '—';
const count = (n: number | null): string => (n === null ? dash : formatCount(n));
function time(node: ExplainNode): string {
  const self = selfTimeMs(node);
  return node.actualTimeMs === null || self === null
    ? dash
    : `${formatMs(self)} / ${formatMs(node.actualTimeMs)}`;
}
/** The costliest step's bar is amber (UI-15, board NebPlan); every other bar is ink. */
const hottest = computed(() => costliest(props.plan, props.widthBy)?.node.id ?? null);
const percent = (node: ExplainNode): string => `${Math.round(share(node, measure.value, props.plan) * 100)}%`;
</script>

<template>
  <CommonContextMenu>
    <CommonContextMenuTrigger as-child>
      <div
        ref="scroller"
        role="treegrid"
        tabindex="0"
        class="focus-visible:ring-ring h-full min-h-0 overflow-auto text-sm outline-none focus-visible:ring-1 focus-visible:ring-inset"
        :aria-label="t('query.plan.tree.label')"
        :aria-rowcount="rows.length + 1"
        :aria-activedescendant="cursorRow ? rowId(cursorRow.node.id) : undefined"
        data-testid="query.plan.tree"
        @keydown="onKeydown"
      >
        <div
          role="none"
          class="relative min-w-[58rem]"
          :style="{ height: `${virtualizer.getTotalSize()}px` }"
        >
          <div
            role="row"
            aria-rowindex="1"
            class="border-line text-text-3 bg-background sticky top-0 z-10 grid items-center gap-2 border-b px-2 text-xs"
            :class="COLUMNS"
            :style="{ height: `${ROW}px` }"
          >
            <span role="columnheader">{{ t('query.plan.column.operation') }}</span>
            <span role="columnheader">{{ t('query.plan.column.relation') }}</span>
            <span role="columnheader" class="text-right">{{ t('query.plan.column.estimated') }}</span>
            <span role="columnheader" class="text-right">{{ t('query.plan.column.actual') }}</span>
            <span role="columnheader" class="text-right">{{ t('query.plan.column.loops') }}</span>
            <span role="columnheader" class="text-right">{{ t('query.plan.column.time') }}</span>
            <span role="columnheader" class="text-right">{{ t('query.plan.column.cost') }}</span>
            <span role="columnheader">{{ t(`query.plan.widthBy.${measure}`) }}</span>
          </div>

          <div
            v-for="{ row, start, index } in visible"
            :id="rowId(row.node.id)"
            :key="row.node.id"
            role="row"
            :aria-level="row.depth + 1"
            :aria-expanded="row.hasChildren ? !collapsed.has(row.node.id) : undefined"
            :aria-selected="selected === row.node.id"
            :aria-rowindex="index + 2"
            class="absolute top-0 left-0 grid w-full cursor-default items-center gap-2 px-2 select-none"
            :class="[
              COLUMNS,
              selected === row.node.id ? 'bg-accent text-text' : 'text-text-2 hover:bg-accent',
              cursor === row.node.id ? 'ring-ring ring-1 ring-inset' : '',
            ]"
            :style="{ height: `${ROW}px`, transform: `translateY(${start}px)` }"
            :data-testid="`query.plan.row.${row.node.id}`"
            @click="choose(row)"
            @contextmenu="cursor = row.node.id"
          >
            <div
              role="gridcell"
              class="flex min-w-0 items-center gap-1"
              :style="{ paddingLeft: `${row.depth * 14}px` }"
            >
              <ChevronRight
                class="size-3.5 shrink-0 transition-transform motion-reduce:transition-none"
                :class="[row.hasChildren ? '' : 'invisible', collapsed.has(row.node.id) ? '' : 'rotate-90']"
                aria-hidden="true"
                @click.stop="setCollapsed(row.node.id, !collapsed.has(row.node.id))"
              />
              <span class="text-text truncate" :title="row.node.detail ?? undefined">{{
                row.node.type
              }}</span>
              <template v-for="highlight in highlights.get(row.node.id) ?? []" :key="highlight.kind">
                <HighlightPill
                  v-if="highlight.kind !== 'estimateMiss'"
                  :highlight="highlight"
                  :testid="`query.plan.highlight.${row.node.id}.${highlight.kind}`"
                  :selected-row="selected === row.node.id"
                />
              </template>
            </div>
            <div role="gridcell" class="truncate">{{ relationName(row.node.relation) }}</div>
            <div role="gridcell" class="text-right font-mono tabular-nums">
              {{ count(row.node.estimatedRows) }}
            </div>
            <div role="gridcell" class="flex items-center justify-end gap-1 font-mono tabular-nums">
              <template v-for="highlight in highlights.get(row.node.id) ?? []" :key="highlight.kind">
                <HighlightPill
                  v-if="highlight.kind === 'estimateMiss'"
                  :highlight="highlight"
                  :testid="`query.plan.highlight.${row.node.id}.${highlight.kind}`"
                  :selected-row="selected === row.node.id"
                />
              </template>
              {{ count(row.node.actualRows) }}
            </div>
            <div role="gridcell" class="text-right font-mono tabular-nums">{{ count(row.node.loops) }}</div>
            <div role="gridcell" class="truncate text-right font-mono tabular-nums">
              {{ time(row.node) }}
            </div>
            <div role="gridcell" class="text-right font-mono tabular-nums">
              {{ row.node.totalCost === null ? dash : formatCost(row.node.totalCost) }}
            </div>
            <div role="gridcell" class="flex items-center gap-1.5">
              <span class="bg-surface-2 h-1.5 min-w-0 flex-1 overflow-hidden rounded-full" aria-hidden="true">
                <span
                  class="block h-full rounded-full"
                  :class="row.node.id === hottest ? 'bg-warning' : 'bg-text'"
                  :data-hottest="row.node.id === hottest ? 'true' : undefined"
                  :style="{ width: percent(row.node) }"
                />
              </span>
              <span class="w-9 text-right font-mono text-xs tabular-nums">{{ percent(row.node) }}</span>
            </div>
          </div>
        </div>
      </div>
    </CommonContextMenuTrigger>
    <CommonContextMenuContent class="min-w-48" data-testid="query.plan.menu">
      <CommonContextMenuItem
        data-testid="query.plan.menu.copyNode"
        @select="cursorRow && emit('copyNode', cursorRow.node)"
      >
        {{ t('query.plan.menu.copyNode') }}
      </CommonContextMenuItem>
      <CommonContextMenuItem
        v-if="canOpenTable && cursorRow?.node.relation"
        data-testid="query.plan.menu.openTable"
        @select="cursorRow?.node.relation && emit('openTable', cursorRow.node.relation)"
      >
        {{ t('query.plan.menu.openTable') }}
      </CommonContextMenuItem>
    </CommonContextMenuContent>
  </CommonContextMenu>
</template>
