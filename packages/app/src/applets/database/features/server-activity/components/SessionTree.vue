<script setup lang="ts">
import { ChevronRight } from '@lucide/vue';
import type { ServerProcess } from '@suite/contracts';
import {
  CommonBadge,
  CommonChip,
  CommonContextMenu,
  CommonContextMenuContent,
  CommonContextMenuItem,
  CommonContextMenuSeparator,
  CommonContextMenuTrigger,
  type CommonStatusTone,
} from '@suite/ui-kit';
import { useVirtualizer } from '@tanstack/vue-virtual';
import { computed, useId, useTemplateRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { visibleControls } from '#app/shared/controls';
import { useSidebarRowHeight } from '#app/shared/row-height';
import type { RowAction } from '../composables/actions';
import { longRunning } from '../composables/filters';
import { formatDuration } from '../composables/format';
import type { SessionColumn, SessionRow, SessionSort } from '../composables/tree';

// The Sessions view's blocking chains (WP 5.10 plan §2.9): a virtualised WAI-ARIA treegrid, one row per session. Focus
// stays on the grid and aria-activedescendant names the current row: ↑ ↓, Page Up/Down, Home and End move it (the
// detail pane follows), → ← expand and collapse (← on a child goes to its blocker), Enter moves focus to the details,
// Mod+C copies the statement, Mod+Enter opens it in a query tab, Mod+. cancels the query, Mod+Backspace ends the
// session, and the context-menu key opens the row's menu. These keys are the grid's own (like the data grid's), so a
// text field keeps its own. Other sessions' text is shown as text, its bidi and control characters as escapes. The
// selected row carries the selection bar, not a fill: its state and duration pills keep their contrast in every theme.

const props = defineProps<{
  rows: SessionRow[];
  selectedId: string | null;
  sort: SessionSort;
  /** Why an action can't run for a session, or null when it can. */
  why: (action: RowAction, process: ServerProcess) => string | null;
  /** ⌘ (macOS) or Ctrl. */
  mac: boolean;
}>();
const emit = defineEmits<{
  select: [id: string];
  toggle: [id: string];
  sort: [column: SessionColumn];
  action: [action: RowAction, process: ServerProcess];
  details: [];
}>();
const { t } = useI18n();
const prefix = useId();
const rowHeight = useSidebarRowHeight();

// The columns keep their widths and the tree scrolls sideways when the area is narrower.
// UI-15 (board NebActivity): the session, its user, what it's doing in words ("Waiting for 412 · 9 s") and its
// statement; its database, client, application and wait are in the detail pane.
const COLUMNS = 'grid-cols-[minmax(6rem,8rem)_9rem_15rem_minmax(14rem,1fr)]';
const HEADERS: { column: SessionColumn | null; key: string }[] = [
  { column: 'id', key: 'id' },
  { column: 'user', key: 'user' },
  { column: 'duration', key: 'doing' },
  { column: null, key: 'query' },
];
const ACTIONS: RowAction[] = ['copy', 'open', 'explain', 'cancelQuery', 'endSession'];
const ACTION_LABELS: Record<RowAction, string> = {
  copy: 'serverActivity.action.copy',
  open: 'serverActivity.action.open',
  explain: 'serverActivity.action.explain',
  cancelQuery: 'serverActivity.action.cancelQuery',
  endSession: 'serverActivity.action.endSessionOnServer',
};

const indexById = computed(() => new Map(props.rows.map((row, index) => [row.process.id, index])));
const current = computed(() => props.rows[indexById.value.get(props.selectedId ?? '') ?? -1] ?? null);
// UI clarity: why each menu item is disabled, or null when it isn't.
const menuBlocked = computed(
  () =>
    Object.fromEntries(
      ACTIONS.map((action) => [
        action,
        current.value ? props.why(action, current.value.process) : t('serverActivity.why.noSelection'),
      ]),
    ) as Record<RowAction, string | null>,
);

const scroller = useTemplateRef<HTMLElement>('scroller');
const virtualizer = useVirtualizer<HTMLElement, HTMLElement>(
  computed(() => ({
    count: props.rows.length,
    getScrollElement: () => scroller.value,
    estimateSize: () => rowHeight.value,
    // The header row sits above the rows inside the scroller.
    paddingStart: rowHeight.value,
    scrollPaddingStart: rowHeight.value,
    overscan: 12,
    initialRect: { width: 1000, height: 400 },
  })),
);
watch(rowHeight, () => virtualizer.value.measure());
const visible = computed(() =>
  virtualizer.value.getVirtualItems().flatMap((item) => {
    const row = props.rows[item.index];
    return row ? [{ row, start: item.start, index: item.index }] : [];
  }),
);

const rowId = (id: string): string => `${prefix}-row-${encodeURIComponent(id)}`;

function moveTo(index: number): void {
  const row = props.rows[Math.max(0, Math.min(props.rows.length - 1, index))];
  if (!row) return;
  emit('select', row.process.id);
  virtualizer.value.scrollToIndex(indexById.value.get(row.process.id) ?? 0, { align: 'auto' });
}

function run(action: RowAction): void {
  const process = current.value?.process;
  if (process && props.why(action, process) === null) emit('action', action, process);
}

/** The grid's own chords: Mod+C, Mod+Enter, Mod+., Mod+Backspace. */
function chord(event: KeyboardEvent): RowAction | null {
  if (!(props.mac ? event.metaKey : event.ctrlKey) || event.altKey || event.shiftKey) return null;
  switch (event.key) {
    case 'c':
    case 'C':
      return 'copy';
    case 'Enter':
      return 'open';
    case '.':
      return 'cancelQuery';
    case 'Backspace':
      return 'endSession';
    default:
      return null;
  }
}

function onKeydown(event: KeyboardEvent): void {
  const action = chord(event);
  if (action) {
    run(action);
    event.preventDefault();
    event.stopPropagation();
    return;
  }
  const index = indexById.value.get(props.selectedId ?? '') ?? -1;
  const row = props.rows[index];
  const page = Math.max(1, Math.floor((scroller.value?.clientHeight ?? 400) / rowHeight.value) - 1);
  switch (event.key) {
    case 'ArrowDown':
      moveTo(index + 1);
      break;
    case 'ArrowUp':
      moveTo(index < 0 ? 0 : index - 1);
      break;
    case 'PageDown':
      moveTo(index + page);
      break;
    case 'PageUp':
      moveTo(index - page);
      break;
    case 'Home':
      moveTo(0);
      break;
    case 'End':
      moveTo(props.rows.length - 1);
      break;
    case 'ArrowRight':
      if (!row) moveTo(0);
      else if (row.expanded) moveTo(index + 1);
      else if (row.hasChildren) emit('toggle', row.process.id);
      break;
    case 'ArrowLeft':
      if (!row) break;
      if (row.expanded) emit('toggle', row.process.id);
      else if (row.depth > 0) {
        let parent = index - 1;
        while (parent > 0 && (props.rows[parent]?.depth ?? 0) >= row.depth) parent--;
        moveTo(parent);
      }
      break;
    case 'Enter':
      if (row) emit('details');
      break;
    default:
      return;
  }
  event.preventDefault();
}

/** What the session is doing, in words: "Running · 14 s", "Waiting for 412 · 9 s", "Idle in a transaction · 3 min". */
function doing(process: ServerProcess): string {
  if (process.background) return t('serverActivity.sessions.background');
  const state =
    process.state === 'waiting' && process.blockedBy.length > 0
      ? t('serverActivity.sessions.doing.waitingFor', { ids: process.blockedBy.join(', ') })
      : t(`serverActivity.sessions.doing.${process.state}`);
  if (process.durationMs === null) return state;
  const text = formatDuration(process.durationMs, t);
  const long = longRunning(process) === 'none' ? text : t('serverActivity.sessions.long', { duration: text });
  return t('serverActivity.sessions.doing.for', { state, duration: long });
}
/** Amber when it waits or holds a transaction open, red when it has run far too long; words, not colour alone. */
/** The doing badge's tone (UI-27, board NebActivity): red when it has run too long, amber when it waits, sits in a
 * transaction or runs long, green while it runs, grey otherwise. */
function doingTone(process: ServerProcess): CommonStatusTone {
  if (longRunning(process) === 'danger') return 'danger';
  if (
    process.state === 'waiting' ||
    process.state === 'idleInTransaction' ||
    longRunning(process) === 'warning'
  )
    return 'warning';
  return process.state === 'active' ? 'success' : 'neutral';
}

const shown = (text: string | null): string => (text === null ? '—' : visibleControls(text));
const oneLine = (text: string | null): string => shown(text === null ? null : text.replace(/\s+/g, ' '));

function ariaSort(column: SessionColumn | null): 'ascending' | 'descending' | undefined {
  if (column === null || props.sort.column !== column) return undefined;
  return props.sort.direction === 'asc' ? 'ascending' : 'descending';
}

function blockedNote(row: SessionRow): string {
  const parts: string[] = [];
  if (row.alsoBlockedBy.length > 0)
    parts.push(t('serverActivity.sessions.alsoBlockedBy', { ids: row.alsoBlockedBy.join(', ') }));
  if (row.missingBlockers.length > 0)
    parts.push(t('serverActivity.sessions.notListed', { ids: row.missingBlockers.join(', ') }));
  return parts.join(' · ');
}
</script>

<template>
  <CommonContextMenu>
    <CommonContextMenuTrigger as-child>
      <div
        ref="scroller"
        role="treegrid"
        tabindex="0"
        class="focus-visible:ring-ring h-full min-h-0 overflow-auto text-sm outline-none focus-visible:ring-1 focus-visible:ring-inset"
        :aria-label="t('serverActivity.sessions.label')"
        :aria-rowcount="rows.length + 1"
        :aria-activedescendant="current ? rowId(current.process.id) : undefined"
        data-testid="serverActivity.sessions.tree"
        @keydown="onKeydown"
      >
        <div
          role="none"
          class="relative min-w-[46rem]"
          :style="{ height: `${virtualizer.getTotalSize()}px` }"
        >
          <div
            role="row"
            aria-rowindex="1"
            class="border-line text-text-3 bg-background sticky top-0 z-10 grid items-center gap-2 border-b px-2 text-xs"
            :class="COLUMNS"
            :style="{ height: `${rowHeight}px` }"
          >
            <span
              v-for="header in HEADERS"
              :key="header.key"
              role="columnheader"
              :aria-sort="ariaSort(header.column)"
            >
              <button
                v-if="header.column"
                type="button"
                class="hover:text-text focus-visible:ring-ring truncate rounded-sm text-left outline-none focus-visible:ring-1"
                :data-testid="`serverActivity.sessions.sort.${header.key}`"
                @click="header.column && emit('sort', header.column)"
              >
                {{ t(`serverActivity.sessions.column.${header.key}`) }}
              </button>
              <template v-else>{{ t(`serverActivity.sessions.column.${header.key}`) }}</template>
            </span>
          </div>

          <div
            v-for="{ row, start, index } in visible"
            :id="rowId(row.process.id)"
            :key="row.process.id"
            role="row"
            :aria-level="row.depth + 1"
            :aria-expanded="row.hasChildren ? row.expanded : undefined"
            :aria-selected="selectedId === row.process.id"
            :aria-rowindex="index + 2"
            class="absolute top-0 left-0 grid w-full cursor-default items-center gap-2 px-2 select-none"
            :class="[
              COLUMNS,
              selectedId === row.process.id
                ? 'text-text shadow-[inset_2px_0_0_var(--selection-bar)]'
                : 'text-text-2 hover:bg-accent',
            ]"
            :style="{ height: `${rowHeight}px`, transform: `translateY(${start}px)` }"
            data-testid="serverActivity.sessions.row"
            :data-process-id="row.process.id"
            @click="emit('select', row.process.id)"
            @dblclick="emit('details')"
            @contextmenu="emit('select', row.process.id)"
          >
            <div
              role="gridcell"
              class="text-text-3 flex min-w-0 items-center gap-1 tabular-nums"
              :style="{ paddingLeft: `${row.depth * 14}px` }"
            >
              <ChevronRight
                class="size-3.5 shrink-0 transition-transform motion-reduce:transition-none"
                :class="[row.hasChildren ? '' : 'invisible', row.expanded ? 'rotate-90' : '']"
                aria-hidden="true"
                @click.stop="emit('toggle', row.process.id)"
              />
              <CommonChip mono class="max-w-full truncate">{{ shown(row.process.id) }}</CommonChip>
              <span
                v-if="row.process.own"
                class="border-line-strong text-text-3 shrink-0 rounded border px-1 font-sans text-[10px]"
                data-testid="serverActivity.sessions.own"
                >{{ t('serverActivity.sessions.own') }}</span
              >
            </div>
            <div role="gridcell" class="text-text truncate font-medium">{{ shown(row.process.user) }}</div>
            <div
              role="gridcell"
              class="min-w-0"
              :data-state="row.process.state"
              data-testid="serverActivity.sessions.doing"
            >
              <CommonBadge :tone="doingTone(row.process)" class="max-w-full"
                ><span class="truncate">{{ doing(row.process) }}</span></CommonBadge
              >
            </div>
            <div role="gridcell" class="flex min-w-0 items-center gap-2">
              <span class="truncate font-mono text-xs">{{ oneLine(row.process.query) }}</span>
              <span
                v-if="blockedNote(row)"
                class="text-text-3 shrink-0 text-xs"
                data-testid="serverActivity.sessions.blockedNote"
                >{{ blockedNote(row) }}</span
              >
            </div>
          </div>
        </div>
      </div>
    </CommonContextMenuTrigger>
    <CommonContextMenuContent class="min-w-56" data-testid="serverActivity.menu">
      <template v-for="action in ACTIONS" :key="action">
        <CommonContextMenuSeparator v-if="action === 'cancelQuery'" />
        <CommonContextMenuItem
          :disabled="menuBlocked[action] !== null"
          :data-testid="`serverActivity.menu.${action}`"
          @select="run(action)"
        >
          <span class="flex flex-col">
            <span>{{ t(ACTION_LABELS[action]) }}</span>
            <span
              v-if="menuBlocked[action]"
              class="text-text-3 text-xs"
              :data-testid="`serverActivity.menu.${action}.reason`"
              >{{ menuBlocked[action] }}</span
            >
          </span>
        </CommonContextMenuItem>
      </template>
    </CommonContextMenuContent>
  </CommonContextMenu>
</template>
