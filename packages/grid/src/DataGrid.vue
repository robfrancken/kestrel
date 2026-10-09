<script setup lang="ts">
import type { SortSpec } from '@suite/contracts';
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch, watchEffect } from 'vue';

import CellView from './cells/CellView.vue';
import { formatCell } from './cells/format';
import { layoutColumns, type ColumnState, type LaidColumn } from './columns';
import { autosizeWidth, canvasMeasure } from './header/autosize';
import ColumnMenu from './header/ColumnMenu.vue';
import HeaderCell from './header/HeaderCell.vue';
import { moveColumn } from './header/reorder';
import { nextSort, sortIndicator } from './header/sort';
import { DEFAULT_LABELS, type GridLabels } from './labels';
import type { RowSource } from './types';
import { useColumnVirtualizer } from './virtual/columns';
import { createFetchWindow } from './virtual/fetch-window';
import { useRowVirtualizer } from './virtual/rows';

// <DataGrid> (spec 02 §9.4). One scroll element holds a sticky header and two panes: the frozen pane (row-number
// gutter and pinned columns, sticky to the left edge) and the scrolling pane. Both axes are virtualized, so the
// DOM holds only the visible window; rows are read from the RowSource on every render and never copied (03 §12).

type Density = 'compact' | 'comfortable';

const props = withDefaults(
  defineProps<{
    source: RowSource;
    density?: Density;
    nullText?: string;
    rowNumbers?: boolean;
    /** Shade every other row (WP 1.9 item 1). */
    alternateRows?: boolean;
    sort?: SortSpec[];
    /** The grid's own text, localized by the owner; English defaults. */
    labels?: Partial<GridLabels>;
  }>(),
  {
    density: undefined,
    nullText: 'NULL',
    rowNumbers: false,
    alternateRows: false,
    sort: () => [],
    labels: () => ({}),
  },
);

const emit = defineEmits<{
  'sort-change': [{ sort: SortSpec[] }];
  'header-filter': [{ column: string }];
  'column-resize': [{ column: string; width: number }];
  'column-reorder': [{ order: string[] }];
  'column-visibility': [{ hidden: string[] }];
}>();

const labels = computed<GridLabels>(() => ({ ...DEFAULT_LABELS, ...props.labels }));

const ROW_HEIGHT: Record<Density, number> = { compact: 24, comfortable: 28 };
const HEADER_HEIGHT: Record<Density, number> = { compact: 28, comfortable: 32 };
const ROW_OVERSCAN = 8;
const COLUMN_OVERSCAN = 2;
/** Rows fetched beyond each edge of the visible range, so a steady scroll finds them already cached. */
const FETCH_OVERSCAN = 100;

// Without a density prop the grid follows the app's data-density on <html> (03 §3).
const documentDensity = ref<Density>(readDocumentDensity());
function readDocumentDensity(): Density {
  return typeof document !== 'undefined' && document.documentElement.dataset['density'] === 'comfortable'
    ? 'comfortable'
    : 'compact';
}
let densityObserver: MutationObserver | null = null;
onMounted(() => {
  densityObserver = new MutationObserver(() => (documentDensity.value = readDocumentDensity()));
  densityObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-density'] });
});
const density = computed<Density>(() => props.density ?? documentDensity.value);
const rowHeight = computed(() => ROW_HEIGHT[density.value]);
const headerHeight = computed(() => HEADER_HEIGHT[density.value]);

// Column changes made in the header (WP 1.9 item 3). The grid emits them for the owner to persist and shows them
// at once from this local state, without mutating its columns; new columns from the owner reset it.
const columnState = shallowRef<ColumnState>({});
watch(
  () => props.source.columns.value,
  () => (columnState.value = {}),
);
const hiddenKeys = computed<ReadonlySet<string>>(
  () =>
    columnState.value.hidden ??
    new Set(props.source.columns.value.filter((column) => column.hidden).map((column) => column.key)),
);
const columnOrder = computed<string[]>(() => [
  ...(columnState.value.order ?? props.source.columns.value.map((column) => column.key)),
]);
const orderedColumns = computed(() => {
  const byKey = new Map(props.source.columns.value.map((column) => [column.key, column]));
  return columnOrder.value.flatMap((key) => byKey.get(key) ?? []);
});

const layout = computed(() =>
  layoutColumns(props.source.columns.value, {
    state: { ...columnState.value, hidden: hiddenKeys.value },
  }),
);
const gutterWidth = computed(() =>
  props.rowNumbers ? Math.max(40, String(props.source.rowCount.value).length * 8 + 16) : 0,
);
const frozenWidth = computed(() => gutterWidth.value + layout.value.pinnedWidth);
const totalWidth = computed(() => frozenWidth.value + layout.value.scrollingWidth);
const rowsHeight = computed(() => props.source.rowCount.value * rowHeight.value);

/** Pinned columns with their left offset inside the frozen pane. */
const pinnedColumns = computed(() => {
  let left = gutterWidth.value;
  return layout.value.pinned.map((laid) => {
    const placed = { ...laid, left };
    left += laid.width;
    return placed;
  });
});

const viewport = ref<HTMLElement | null>(null);
const rowVirtualizer = useRowVirtualizer(viewport, {
  count: () => props.source.rowCount.value,
  rowHeight: () => rowHeight.value,
  headerHeight: () => headerHeight.value,
  overscan: ROW_OVERSCAN,
});
const columnVirtualizer = useColumnVirtualizer(viewport, {
  columns: () => layout.value.scrolling,
  frozenWidth: () => frozenWidth.value,
  overscan: COLUMN_OVERSCAN,
});

/** The scrolling columns in the DOM, with their left offset inside the scrolling pane. */
const scrollingColumns = computed(() => {
  const all = layout.value.scrolling;
  const placed: (LaidColumn & { left: number })[] = [];
  for (const item of columnVirtualizer.value.getVirtualItems()) {
    const laid = all[item.index];
    if (laid) placed.push({ ...laid, left: item.start - frozenWidth.value });
  }
  return placed;
});

/** The rows in the DOM. Reading `version` here re-renders them when the source's cache changes. */
const rows = computed(() => {
  void props.source.version.value;
  const offset = headerHeight.value;
  return rowVirtualizer.value.getVirtualItems().map((item) => ({
    index: item.index,
    top: item.start - offset,
    cells: props.source.getRow(item.index),
  }));
});

const fetchWindow = createFetchWindow({
  ensureRange: (start, end) => props.source.ensureRange(start, end),
  rowCount: () => props.source.rowCount.value,
  overscan: FETCH_OVERSCAN,
});
watchEffect(() => {
  const range = rowVirtualizer.value.range;
  if (range) fetchWindow.update(range.startIndex, range.endIndex + 1);
});
watch(
  () => [props.source, props.source.rowCount.value],
  () => fetchWindow.refresh(),
);
onBeforeUnmount(() => {
  fetchWindow.dispose();
  densityObserver?.disconnect();
});

function onSort(column: string, additive: boolean): void {
  emit('sort-change', { sort: nextSort(props.sort, column, additive) });
}

function onResize(column: string, width: number, done: boolean): void {
  columnState.value = { ...columnState.value, widths: { ...columnState.value.widths, [column]: width } };
  if (done) emit('column-resize', { column, width });
}

let measure: ((text: string) => number) | null = null;
/** Header actions (icons, sort indicator, filter and menu buttons) next to the header text. */
const HEADER_CHROME = 56;
function onAutosize(laid: LaidColumn): void {
  measure ??= canvasMeasure(
    `12px ${getComputedStyle(viewport.value ?? document.body).fontFamily || 'monospace'}`,
  );
  const samples = rows.value.flatMap((row) =>
    row.cells ? [formatCell(row.cells[laid.index], laid.column, { nullText: props.nullText }).text] : [],
  );
  const header = `${laid.column.name} ${laid.column.typeName}`;
  const width = autosizeWidth(header, samples, (text) =>
    text === header ? measure!(text) + HEADER_CHROME : measure!(text),
  );
  onResize(laid.key, width, true);
}

let dragging: string | null = null;
function startDrag(column: string): void {
  dragging = column;
}
function onDrop(target: string, side: 'before' | 'after'): void {
  const key = dragging;
  dragging = null;
  if (!key || key === target) return;
  const order = moveColumn(columnOrder.value, key, target, side);
  columnState.value = { ...columnState.value, order };
  emit('column-reorder', { order });
}

function setVisible(column: string, visible: boolean): void {
  const hidden = new Set(hiddenKeys.value);
  if (visible) hidden.delete(column);
  else hidden.add(column);
  columnState.value = { ...columnState.value, hidden };
  emit('column-visibility', { hidden: columnOrder.value.filter((key) => hidden.has(key)) });
}

// Per-column renderers: a `cell-<column key>` slot gets { value, row, column } and replaces CellView.
const slots =
  defineSlots<Record<string, (scope: { value: unknown; row: number; column: unknown }) => unknown>>();
const slotFor = (key: string) => slots[`cell-${key}`];

const px = (value: number) => `${value}px`;
</script>

<template>
  <div
    data-testid="grid.root"
    role="grid"
    class="grid-root"
    :data-density="density"
    :aria-rowcount="source.rowCount.value + 1"
    :aria-colcount="layout.pinned.length + layout.scrolling.length"
    :style="{ '--grid-row-height': px(rowHeight), '--grid-header-height': px(headerHeight) }"
  >
    <div ref="viewport" data-testid="grid.viewport" class="grid-viewport" tabindex="0">
      <div class="grid-canvas" :style="{ width: px(totalWidth), height: px(headerHeight + rowsHeight) }">
        <div data-part="header" class="grid-header" role="row" :style="{ width: px(totalWidth) }">
          <div class="grid-frozen grid-header-frozen" :style="{ width: px(frozenWidth) }">
            <div v-if="rowNumbers" class="grid-gutter-head" :style="{ width: px(gutterWidth) }"></div>
            <HeaderCell
              v-for="column in pinnedColumns"
              :key="column.key"
              :column="column.column"
              :left="column.left"
              :width="column.width"
              :sort="sortIndicator(sort, column.key)"
              :labels="labels"
              @sort="onSort(column.key, $event)"
              @filter="emit('header-filter', { column: column.key })"
              @resize="(width, done) => onResize(column.key, width, done)"
              @autosize="onAutosize(column)"
              @dragstart="startDrag(column.key)"
              @drop="onDrop(column.key, $event)"
            >
              <template #menu>
                <ColumnMenu
                  :column="column.key"
                  :columns="orderedColumns"
                  :hidden="hiddenKeys"
                  :labels="labels"
                  @hide="setVisible($event, false)"
                  @toggle="(key, visible) => setVisible(key, visible)"
                />
              </template>
            </HeaderCell>
          </div>
          <div class="grid-header-scroll" :style="{ width: px(layout.scrollingWidth) }">
            <HeaderCell
              v-for="column in scrollingColumns"
              :key="column.key"
              :column="column.column"
              :left="column.left"
              :width="column.width"
              :sort="sortIndicator(sort, column.key)"
              :labels="labels"
              @sort="onSort(column.key, $event)"
              @filter="emit('header-filter', { column: column.key })"
              @resize="(width, done) => onResize(column.key, width, done)"
              @autosize="onAutosize(column)"
              @dragstart="startDrag(column.key)"
              @drop="onDrop(column.key, $event)"
            >
              <template #menu>
                <ColumnMenu
                  :column="column.key"
                  :columns="orderedColumns"
                  :hidden="hiddenKeys"
                  :labels="labels"
                  @hide="setVisible($event, false)"
                  @toggle="(key, visible) => setVisible(key, visible)"
                />
              </template>
            </HeaderCell>
          </div>
        </div>
        <div class="grid-body" :style="{ height: px(rowsHeight) }">
          <div data-pane="pinned" class="grid-frozen grid-pane" :style="{ width: px(frozenWidth) }">
            <div
              v-for="row in rows"
              :key="row.index"
              class="grid-row"
              :class="{ 'is-alt': alternateRows && row.index % 2 === 1 }"
              :data-row="row.index"
              :data-placeholder="row.cells ? undefined : ''"
              :style="{ transform: `translateY(${row.top}px)` }"
            >
              <div v-if="rowNumbers" data-gutter class="grid-gutter" :style="{ width: px(gutterWidth) }">
                {{ row.index + 1 }}
              </div>
              <template v-if="row.cells">
                <div
                  v-for="column in pinnedColumns"
                  :key="column.key"
                  role="gridcell"
                  class="grid-cell"
                  :data-column="column.key"
                  :style="{ left: px(column.left), width: px(column.width) }"
                >
                  <slot
                    v-if="slotFor(column.key)"
                    :name="`cell-${column.key}`"
                    :value="row.cells[column.index]"
                    :row="row.index"
                    :column="column.column"
                  />
                  <CellView
                    v-else
                    :value="row.cells[column.index]"
                    :column="column.column"
                    :null-text="nullText"
                  />
                </div>
              </template>
              <template v-else>
                <div
                  v-for="column in pinnedColumns"
                  :key="column.key"
                  class="grid-cell grid-skeleton"
                  :style="{ left: px(column.left), width: px(column.width) }"
                ></div>
              </template>
            </div>
          </div>
          <div data-pane="scroll" class="grid-pane" :style="{ width: px(layout.scrollingWidth) }">
            <div
              v-for="row in rows"
              :key="row.index"
              class="grid-row"
              :class="{ 'is-alt': alternateRows && row.index % 2 === 1 }"
              :data-row="row.index"
              :data-placeholder="row.cells ? undefined : ''"
              :style="{ transform: `translateY(${row.top}px)` }"
            >
              <template v-if="row.cells">
                <div
                  v-for="column in scrollingColumns"
                  :key="column.key"
                  role="gridcell"
                  class="grid-cell"
                  :data-column="column.key"
                  :style="{ left: px(column.left), width: px(column.width) }"
                >
                  <slot
                    v-if="slotFor(column.key)"
                    :name="`cell-${column.key}`"
                    :value="row.cells[column.index]"
                    :row="row.index"
                    :column="column.column"
                  />
                  <CellView
                    v-else
                    :value="row.cells[column.index]"
                    :column="column.column"
                    :null-text="nullText"
                  />
                </div>
              </template>
              <template v-else>
                <div
                  v-for="column in scrollingColumns"
                  :key="column.key"
                  class="grid-cell grid-skeleton"
                  :style="{ left: px(column.left), width: px(column.width) }"
                ></div>
              </template>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.grid-root {
  position: relative;
  height: 100%;
  min-height: 0;
  font-family: var(--ft-font-mono);
  font-size: 12px;
  color: var(--foreground);
  background: var(--background);
}

.grid-viewport {
  position: absolute;
  inset: 0;
  overflow: auto;
  outline: none;
  overscroll-behavior: contain;
}

.grid-canvas {
  position: relative;
}

.grid-header {
  position: sticky;
  top: 0;
  z-index: 3;
  display: flex;
  height: var(--grid-header-height);
  background: var(--grid-header);
  border-bottom: 1px solid var(--grid-gridline);
}

.grid-frozen {
  position: sticky;
  left: 0;
  z-index: 1;
  flex: none;
  background: var(--background);
}

.grid-header-frozen {
  z-index: 4;
  height: 100%;
  background: var(--grid-header);
}

.grid-header-scroll {
  position: relative;
  flex: none;
  height: 100%;
}

.grid-gutter-head {
  height: 100%;
  border-right: 1px solid var(--grid-gridline);
}

.grid-body {
  display: flex;
}

.grid-pane {
  position: relative;
  flex: none;
  height: 100%;
  contain: strict;
}

.grid-row {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  height: var(--grid-row-height);
  background: var(--background);
  border-bottom: 1px solid var(--grid-gridline);
  contain: layout style;
}

.grid-row.is-alt {
  background: var(--grid-row-alt);
}

.grid-cell {
  position: absolute;
  top: 0;
  bottom: 0;
  padding: 0 8px;
  overflow: hidden;
  line-height: calc(var(--grid-row-height) - 1px);
  white-space: nowrap;
  text-overflow: ellipsis;
  border-right: 1px solid var(--grid-gridline);
}

.grid-skeleton::after {
  content: '';
  position: absolute;
  top: 35%;
  bottom: 35%;
  left: 8px;
  right: 30%;
  border-radius: 2px;
  background: var(--grid-gridline);
}

.grid-gutter {
  position: absolute;
  top: 0;
  bottom: 0;
  left: 0;
  padding: 0 6px;
  overflow: hidden;
  line-height: calc(var(--grid-row-height) - 1px);
  text-align: right;
  color: var(--grid-null);
  font-variant-numeric: tabular-nums;
  background: var(--grid-header);
  border-right: 1px solid var(--grid-gridline);
}
</style>

<style>
/* Cell values (CellView). Not scoped: CellView is a functional component that renders inside the grid. */
.grid-root .grid-value {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: pre;
}

.grid-root .grid-value.align-right {
  text-align: right;
}

.grid-root .grid-value.is-number {
  font-variant-numeric: tabular-nums;
}

.grid-root .grid-value.is-null {
  display: inline-block;
  max-width: 100%;
  padding: 0 4px;
  font-size: 10px;
  font-weight: 600;
  line-height: 14px;
  vertical-align: middle;
  color: var(--grid-null);
  border: 1px solid var(--grid-gridline);
  border-radius: 3px;
}

.grid-root .grid-value.is-null.align-right {
  float: right;
}

.grid-root .grid-value.is-boolean,
.grid-root .grid-value.is-binary,
.grid-root .grid-value.is-large {
  color: var(--muted-foreground);
}
</style>
