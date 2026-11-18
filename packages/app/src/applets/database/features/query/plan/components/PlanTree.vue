<script setup lang="ts">
import { ArrowDownUp, ChevronRight, Layers, Link2, Search, Table2 } from '@lucide/vue';
import type { ExplainNode, ExplainPlan, ObjectRef } from '@suite/contracts';
import {
  CommonChip,
  CommonContextMenu,
  CommonContextMenuContent,
  CommonContextMenuItem,
  CommonContextMenuTrigger,
} from '@suite/ui-kit';
import { useVirtualizer } from '@tanstack/vue-virtual';
import { computed, shallowRef, useId, useTemplateRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { formatCount } from '#app/applets/database/features/query/composables/display';
import { costliest, flatten, highlightsByNode, measureOf, share, type PlanRow, type WidthBy } from '../model';
import { stepWords } from '../words';
import HighlightPill from './HighlightPill.vue';

// The plan as a tree (WP 5.9 plan Task F1b; UI-15, board NebPlan): a virtualised WAI-ARIA treegrid, one row per step
// leading with a small icon for its kind and what it does in words (words.ts), then its rows as a chip and a bar for its
// share of the whole in grey; the costliest step is tinted red, with a red bar (UI-27, board NebPlan). The engine's step names, loops, times and costs are in the details panel and the Text view. Focus stays on the grid and aria-activedescendant names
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

const ROW = 40;
// The columns keep their widths and the tree scrolls sideways when the area is narrower. In a tree under 36rem (beside
// the details panel, say), Rows and Cost narrow and the step takes what's left, so the Cost column stays in view.
const COLUMNS = 'grid-cols-[minmax(16rem,1fr)_9rem_9rem] @max-xl:grid-cols-[minmax(8rem,1fr)_7rem_6rem]';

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

/** What the step does, in words (UI-15, board NebPlan); its engine name is the tooltip and in the details. */
function words(node: ExplainNode): string {
  const { key, params } = stepWords(node);
  return t(`query.plan.step.${key}`, params);
}
/** The rows it gave: measured under ANALYZE, else the estimate. */
/** A step's icon, from the engine's node type (UI-27, board NebPlan): a lookup, a read, a join, a sort, or other. */
function iconOf(node: ExplainNode) {
  const type = node.type.toLowerCase();
  if (/index|lookup|seek/.test(type)) return Search;
  if (/scan|table/.test(type)) return Table2;
  if (/join|loop|hash/.test(type)) return Link2;
  if (/sort|order/.test(type)) return ArrowDownUp;
  return Layers;
}

function rowsText(node: ExplainNode): string {
  if (node.actualRows !== null)
    return t('query.plan.step.rows', { n: formatCount(node.actualRows) }, node.actualRows);
  if (node.estimatedRows !== null)
    return t('query.plan.step.rowsAbout', { n: formatCount(node.estimatedRows) }, node.estimatedRows);
  return '';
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
        class="focus-visible:ring-ring @container h-full min-h-0 overflow-auto text-sm outline-none focus-visible:ring-1 focus-visible:ring-inset"
        :aria-label="t('query.plan.tree.label')"
        :style="{ scrollPaddingTop: `${ROW}px` }"
        :aria-rowcount="rows.length + 1"
        :aria-activedescendant="cursorRow ? rowId(cursorRow.node.id) : undefined"
        data-testid="query.plan.tree"
        @keydown="onKeydown"
      >
        <div
          role="none"
          class="relative min-w-[36rem] @max-xl:min-w-[24rem]"
          :style="{ height: `${virtualizer.getTotalSize()}px` }"
        >
          <div
            role="row"
            aria-rowindex="1"
            class="border-line text-text-3 bg-background sticky top-0 z-10 grid items-center gap-3 border-b px-3 text-xs"
            :class="COLUMNS"
            :style="{ height: `${ROW}px` }"
          >
            <span role="columnheader">{{ t('query.plan.step.column') }}</span>
            <span role="columnheader" class="text-right">{{ t('query.plan.column.actual') }}</span>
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
            class="absolute top-0 left-0 grid w-full cursor-default items-center gap-3 px-3 select-none"
            :class="[
              COLUMNS,
              selected === row.node.id
                ? 'bg-accent text-text'
                : row.node.id === hottest
                  ? 'bg-danger-soft text-text'
                  : 'text-text hover:bg-accent',
              'rounded-[10px]',
              cursor === row.node.id ? 'ring-ring ring-1 ring-inset' : '',
            ]"
            :style="{ height: `${ROW}px`, transform: `translateY(${start}px)` }"
            :data-testid="`query.plan.row.${row.node.id}`"
            @click="choose(row)"
            @contextmenu="cursor = row.node.id"
          >
            <div
              role="gridcell"
              class="flex min-w-0 items-center gap-1.5"
              :style="{ paddingLeft: `${row.depth * 16}px` }"
            >
              <ChevronRight
                class="text-text-3 size-3.5 shrink-0 transition-transform motion-reduce:transition-none"
                :class="[row.hasChildren ? '' : 'invisible', collapsed.has(row.node.id) ? '' : 'rotate-90']"
                aria-hidden="true"
                @click.stop="setCollapsed(row.node.id, !collapsed.has(row.node.id))"
              />
              <component
                :is="iconOf(row.node)"
                class="size-4 shrink-0"
                :class="row.node.id === hottest ? 'text-danger' : 'text-text-2'"
                aria-hidden="true"
              />
              <span
                class="truncate"
                translate="no"
                :title="row.node.detail ? `${row.node.type}: ${row.node.detail}` : row.node.type"
                :data-testid="`query.plan.words.${row.node.id}`"
                >{{ words(row.node) }}</span
              >
              <HighlightPill
                v-for="highlight in highlights.get(row.node.id) ?? []"
                :key="highlight.kind"
                :highlight="highlight"
                :testid="`query.plan.highlight.${row.node.id}.${highlight.kind}`"
                :selected-row="selected === row.node.id"
              />
            </div>
            <div role="gridcell" class="flex justify-end tabular-nums">
              <CommonChip class="max-w-full truncate">{{ rowsText(row.node) }}</CommonChip>
            </div>
            <div role="gridcell" class="flex items-center gap-2">
              <span
                class="bg-neutral-soft h-1.5 min-w-0 flex-1 overflow-hidden rounded-full"
                aria-hidden="true"
              >
                <span
                  class="block h-full rounded-full"
                  :class="row.node.id === hottest ? 'bg-danger' : 'bg-text-3'"
                  :data-hottest="row.node.id === hottest ? 'true' : undefined"
                  :style="{ width: percent(row.node) }"
                />
              </span>
              <span
                class="w-9 text-right text-xs font-semibold tabular-nums"
                :class="row.node.id === hottest ? 'text-danger' : 'text-text-2'"
                >{{ percent(row.node) }}</span
              >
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
