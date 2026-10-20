<script setup lang="ts">
import type { CellValue, EditValue, RowRange, SortSpec } from '@suite/contracts';
import {
  computed,
  nextTick,
  useId,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowRef,
  watch,
  watchEffect,
} from 'vue';

import { sortAnnouncement } from './a11y/announce';
import { ariaColIndex, ariaRowIndex, cellId } from './a11y/aria';
import CellView from './cells/CellView.vue';
import { parseClipboard } from './clipboard/parse';
import { formatCell } from './cells/format';
import { markFirstRows } from './first-rows-mark';
import { gridMetrics, readDocumentFontSize, type Density } from './metrics';
import CellEditor from './editing/CellEditor.vue';
import { createEditController, selectedCells } from './editing/controller';
import { errorText, type EditMove, type EditorSlotProps } from './editing/editor';
import { displayRowCount, overlayValue, rowOverlay, type RowOverlay } from './editing/overlay';
import { validate } from './editing/validate';
import { layoutColumns, type ColumnState, type LaidColumn } from './columns';
import { autosizeWidth, canvasMeasure } from './header/autosize';
import ColumnMenu from './header/ColumnMenu.vue';
import HeaderCell from './header/HeaderCell.vue';
import { moveColumn } from './header/reorder';
import { nextSort, sortIndicator } from './header/sort';
import { DEFAULT_LABELS, type GridLabels } from './labels';
import { builtinItems, menuFor, type CopyFormat } from './menu/builtin';
import GridContextMenu from './menu/GridContextMenu.vue';
import type { GridColumn, GridEditState, GridMenuItem, GridTarget, RowSource } from './types';
import { detectPlatform, gridKeyAction, hasMod } from './selection/keyboard';
import {
  clampSelection,
  clickCell,
  collapseSelection,
  dragTo,
  EMPTY_SELECTION,
  isCellSelected,
  isRowSelected,
  move,
  sameSelection,
  selectAll,
  selectColumns,
  selectedRanges,
  selectedWholeRows,
  selectRows,
  type CellPos,
  type SelectionBounds,
  type SelectionState,
} from './selection/model';
import { scrollIntoView } from './selection/scroll-into-view';
import { useColumnVirtualizer } from './virtual/columns';
import { createFetchWindow } from './virtual/fetch-window';
import { useRowVirtualizer } from './virtual/rows';

// <DataGrid> (spec 02 §9.4). One scroll element holds a sticky header and two panes: the frozen pane (row-number
// gutter and pinned columns, sticky to the left edge) and the scrolling pane. Both axes are virtualized, so the
// DOM holds only the visible window; rows are read from the RowSource on every render and never copied (03 §12).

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
    /** The owner's context-menu items for a target; the grid appends its copy items (WP 1.9 item 9). */
    contextMenu?: (target: GridTarget) => GridMenuItem[];
    /** Staged edits the owner applied (WP 1.9 item 6); pass a new object when they change. */
    editState?: GridEditState;
    /**
     * Offer Pin/Unpin column in the column menu (DATA-5). Opt in only when the owner persists `column-pin` into
     * the columns it passes back: otherwise its next column update drops the pin.
     */
    pinnable?: boolean;
    /** No editing at all: no editor opens and no edit, set-null or insert-row is emitted. */
    readOnly?: boolean;
  }>(),
  {
    density: undefined,
    nullText: 'NULL',
    rowNumbers: false,
    alternateRows: false,
    sort: () => [],
    labels: () => ({}),
    contextMenu: undefined,
    editState: undefined,
    pinnable: false,
    readOnly: false,
  },
);

const emit = defineEmits<{
  'sort-change': [{ sort: SortSpec[] }];
  'header-filter': [{ column: string }];
  'column-resize': [{ column: string; width: number }];
  'column-reorder': [{ order: string[] }];
  'column-visibility': [{ hidden: string[] }];
  'column-pin': [{ pinned: string[] }];
  'selection-change': [{ ranges: RowRange[]; active: { row: number; column: string } | null }];
  'delete-rows': [{ rows: number[] }];
  'open-cell': [{ row: number; column: string }];
  copy: [{ ranges: RowRange[]; format: CopyFormat; includeHeaders: boolean }];
  paste: [{ anchor: { row: number; column: string }; matrix: string[][] }];
  'follow-fk': [{ row: number; column: string }];
  edit: [{ row: number; column: string; value: EditValue }];
  'set-null': [{ cells: { row: number; column: string }[] }];
  'insert-row': [{ after: number | null }];
}>();

const labels = computed<GridLabels>(() => ({ ...DEFAULT_LABELS, ...props.labels }));

const ROW_OVERSCAN = 8;
const COLUMN_OVERSCAN = 2;
/** Past the browser's height cap, rows are placed in blocks of this many (see rowBlock). */
const ROW_BLOCK = 1_000;
/** Rows fetched beyond each edge of the visible range, so a steady scroll finds them already cached. */
const FETCH_OVERSCAN = 100;

// A performance mark when each source first paints rows, for benchmarks and E2E waits (04 §6).
let stopFirstRowsMark: (() => void) | null = null;
watch(
  () => props.source,
  (source) => {
    stopFirstRowsMark?.();
    stopFirstRowsMark = markFirstRows(source);
  },
  { immediate: true },
);
onBeforeUnmount(() => stopFirstRowsMark?.());

// Without a density prop the grid follows the app's data-density on <html> (03 §3), and always its grid font
// size (`--suite-grid-font-size`, APP-3), which the app sets as an inline style there.
const documentDensity = ref<Density>(readDocumentDensity());
const documentFontSize = ref(readDocumentFontSize());
function readDocumentDensity(): Density {
  return typeof document !== 'undefined' && document.documentElement.dataset['density'] === 'comfortable'
    ? 'comfortable'
    : 'compact';
}
let densityObserver: MutationObserver | null = null;
onMounted(() => {
  densityObserver = new MutationObserver(() => {
    documentDensity.value = readDocumentDensity();
    documentFontSize.value = readDocumentFontSize();
  });
  densityObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-density', 'style'],
  });
});
const density = computed<Density>(() => props.density ?? documentDensity.value);
const metrics = computed(() => gridMetrics(documentFontSize.value, density.value));
const rowHeight = computed(() => metrics.value.rowHeight);
const headerHeight = computed(() => metrics.value.headerHeight);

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
const pinnedKeys = computed<ReadonlySet<string>>(
  () =>
    columnState.value.pinned ??
    new Set(props.source.columns.value.filter((column) => column.pinned).map((column) => column.key)),
);
const columnOrder = computed<string[]>(() => [
  ...(columnState.value.order ?? props.source.columns.value.map((column) => column.key)),
]);
const orderedColumns = computed(() => {
  const byKey = new Map(props.source.columns.value.map((column) => [column.key, column]));
  return columnOrder.value.flatMap((key) => byKey.get(key) ?? []);
});

// Rows shown: the source's, then the owner's inserted rows (editState). Inserted rows need the gutter for their
// "+", so it shows whenever there are any, even without row numbers.
const totalRows = computed(() => displayRowCount(props.source.rowCount.value, props.editState));
const showGutter = computed(() => props.rowNumbers || (props.editState?.inserted.length ?? 0) > 0);
/** A mono digit is about 0.65 em: 8 px at the default 12 px font. */
const digitWidth = computed(() => Math.ceil(documentFontSize.value * 0.65));
const gutterWidth = computed(() =>
  showGutter.value ? Math.max(40, String(totalRows.value).length * digitWidth.value + 16) : 0,
);

const viewport = ref<HTMLElement | null>(null);
// Columns narrower than the viewport stretch to its edge (columns.ts), so the layout follows the viewport's
// inner width: read on mount, then on every resize (window, panels, a scrollbar coming or going). The columns
// never grow past it, so filling never brings in a scrollbar that would resize it again.
const viewportWidth = ref(0);
let viewportObserver: ResizeObserver | null = null;
onMounted(() => {
  viewportWidth.value = viewportSize().width;
  if (!viewport.value || typeof ResizeObserver === 'undefined') return;
  viewportObserver = new ResizeObserver(() => (viewportWidth.value = viewportSize().width));
  viewportObserver.observe(viewport.value);
});

const layout = computed(() =>
  layoutColumns(props.source.columns.value, {
    state: { ...columnState.value, hidden: hiddenKeys.value, pinned: pinnedKeys.value },
    fillWidth: viewportWidth.value - gutterWidth.value,
  }),
);
const frozenWidth = computed(() => gutterWidth.value + layout.value.pinnedWidth);
const totalWidth = computed(() => frozenWidth.value + layout.value.scrollingWidth);

/** Pinned columns with their left offset inside the frozen pane. */
const pinnedColumns = computed(() => {
  let left = gutterWidth.value;
  return layout.value.pinned.map((laid, pos) => {
    const placed = { ...laid, left, pos };
    left += laid.width;
    return placed;
  });
});

const {
  virtualizer: rowVirtualizer,
  shift: rowShift,
  canvasHeight: rowsHeight,
  scaled: rowsScaled,
  offset: rowsOffset,
  scrollToOffset,
} = useRowVirtualizer(viewport, {
  count: () => totalRows.value,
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
  const pinnedCount = layout.value.pinned.length;
  const placed: (LaidColumn & { left: number; pos: number })[] = [];
  for (const item of columnVirtualizer.value.getVirtualItems()) {
    const laid = all[item.index];
    if (laid) placed.push({ ...laid, left: item.start - frozenWidth.value, pos: pinnedCount + item.index });
  }
  return placed;
});

/**
 * Past the browser's height cap the rows' place in the canvas moves with every scroll (rowShift): the rows sit in
 * a block, positioned from its first row, and the block alone moves. A row's own transform changes only when the
 * block starts at another multiple of ROW_BLOCK, so a scroll frame writes one style, not one per row. Below the
 * cap the block is the whole canvas: rows are placed from row 0, as without it.
 */
const rowBlock = computed(() => {
  if (!rowsScaled.value) return 0;
  const first = rowVirtualizer.value.getVirtualItems()[0]?.index ?? 0;
  return first - (first % ROW_BLOCK);
});
const blockStyle = computed(() => {
  const top = rowBlock.value * rowHeight.value + rowShift.value;
  return top ? { transform: `translateY(${top}px)` } : undefined;
});

interface RenderRow {
  index: number;
  top: number;
  /** The source's row; an empty row for an inserted one; undefined while loading. */
  cells: readonly CellValue[] | undefined;
  overlay: RowOverlay;
}

const INSERTED_ROW: readonly CellValue[] = Object.freeze([]);

/**
 * The rows in the DOM. Reading `version` here re-renders them when the source's cache changes; a new editState
 * re-renders them too, and its overlay (dirty, inserted, deleted) is worked out once per row.
 */
const rows = computed<RenderRow[]>(() => {
  void props.source.version.value;
  const offset = headerHeight.value + rowBlock.value * rowHeight.value;
  const state = props.editState;
  const rowCount = props.source.rowCount.value;
  return rowVirtualizer.value.getVirtualItems().map((item) => {
    const overlay = rowOverlay(state, item.index, rowCount);
    return {
      index: item.index,
      top: item.start - offset,
      cells: overlay.inserted ? INSERTED_ROW : props.source.getRow(item.index),
      overlay,
    };
  });
});

/** What a rendered cell shows: its staged value where the overlay has one. */
const shown = (row: RenderRow, column: LaidColumn): CellValue | undefined =>
  overlayValue(props.editState, row.overlay, row.index, column.key, row.cells?.[column.index]);
const isDirty = (row: RenderRow, key: string) => row.overlay.dirty?.has(key) ?? false;

const fetchWindow = createFetchWindow({
  ensureRange: (start, end) => props.source.ensureRange(start, end),
  rowCount: () => props.source.rowCount.value,
  overscan: FETCH_OVERSCAN,
});
watchEffect(() => {
  const virtualizer = rowVirtualizer.value;
  // `range` is computed lazily by getVirtualItems(); this effect runs before the template calls it, and `range`
  // isn't reactive, so read it through getVirtualItems() or a grid whose layout never changes never fetches rows.
  virtualizer.getVirtualItems();
  const range = virtualizer.range;
  if (range) fetchWindow.update(range.startIndex, range.endIndex + 1);
});
watch(
  () => [props.source, props.source.rowCount.value],
  () => fetchWindow.refresh(),
);
onBeforeUnmount(() => {
  fetchWindow.dispose();
  stopSelecting();
  densityObserver?.disconnect();
  viewportObserver?.disconnect();
});

function onSort(column: string, additive: boolean): void {
  emit('sort-change', { sort: nextSort(props.sort, column, additive) });
}

function onResize(column: string, width: number, done: boolean): void {
  columnState.value = { ...columnState.value, widths: { ...columnState.value.widths, [column]: width } };
  if (done) emit('column-resize', { column, width });
}

/** Text measurement in the cells' font; made again when the grid font changes. */
let measure: { font: string; width: (text: string) => number } | null = null;
/** Header actions (icons, sort indicator, filter and menu buttons) next to the column name. */
const HEADER_CHROME = 56;
/** The type name's line is set at 10/12 of the font size (WP 1.9 §3). */
const TYPE_SCALE = 10 / 12;
function onAutosize(laid: LaidColumn): void {
  const family = getComputedStyle(viewport.value ?? document.body).fontFamily || 'monospace';
  const font = `${documentFontSize.value}px ${family}`;
  if (measure?.font !== font) measure = { font, width: canvasMeasure(font) };
  const width = measure.width;
  const samples = rows.value.flatMap((row) =>
    row.cells ? [formatCell(shown(row, laid), laid.column, { nullText: props.nullText }).text] : [],
  );
  // The header has two lines: the name with its actions, and the smaller type name below; the wider one counts.
  const header = laid.column.name;
  const headerWidth = Math.max(width(header) + HEADER_CHROME, width(laid.column.typeName) * TYPE_SCALE);
  onResize(
    laid.key,
    autosizeWidth(header, samples, (text) => (text === header ? headerWidth : width(text))),
    true,
  );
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

/** Pins a column into the frozen pane or takes it out (DATA-5); the event lists every pinned column. */
function setPinned(column: string, pinned: boolean): void {
  const keys = new Set(pinnedKeys.value);
  if (pinned) keys.add(column);
  else keys.delete(column);
  columnState.value = { ...columnState.value, pinned: keys };
  emit('column-pin', { pinned: columnOrder.value.filter((key) => keys.has(key)) });
}

// Selection (WP 1.9 items 4 and 5). One shallow state object for the whole grid: cells read it while they
// render, so a change re-renders the visible window once and nothing is watched per cell (03 §12). Columns are
// display positions among the visible columns; events name columns by key and ranges by source index.
const platform = detectPlatform();
const displayColumns = computed<LaidColumn[]>(() => [...layout.value.pinned, ...layout.value.scrolling]);
const selection = shallowRef<SelectionState>(EMPTY_SELECTION);

function viewportSize(): { width: number; height: number } {
  const el = viewport.value;
  return {
    width: el ? el.clientWidth || el.offsetWidth : 0,
    height: el ? el.clientHeight || el.offsetHeight : 0,
  };
}

function bounds(): SelectionBounds {
  const pageRows = Math.floor((viewportSize().height - headerHeight.value) / rowHeight.value) - 1;
  return {
    rowCount: totalRows.value,
    colCount: displayColumns.value.length,
    pageRows: Math.max(1, pageRows),
  };
}

const cellRef = (pos: CellPos) => ({ row: pos.row, column: displayColumns.value[pos.col]?.key ?? '' });

// Editing (WP 1.9 item 6). The controller decides what may be edited and what a commit emits; the owner stages
// the change and passes editState back. A staged value (even a staged NULL) wins over the source's.
const sourceIndex = computed(() => new Map(props.source.columns.value.map((column, i) => [column.key, i])));

function cellValue(row: number, column: GridColumn): CellValue | undefined {
  const overlay = rowOverlay(props.editState, row, props.source.rowCount.value);
  const index = sourceIndex.value.get(column.key);
  // An inserted row's unset cell is NULL to edit (it renders empty).
  const base = overlay.inserted ? null : index === undefined ? undefined : props.source.getRow(row)?.[index];
  return overlayValue(props.editState, overlay, row, column.key, base);
}

const editor = createEditController({
  readOnly: () => props.readOnly,
  column: (col) => displayColumns.value[col]?.column,
  value: cellValue,
  deleted: (row) => props.editState?.deleted.has(row) ?? false,
  emitEdit: (row, column, value) => emit('edit', { row, column, value }),
  emitSetNull: (cells) => emit('set-null', { cells }),
  finished: finishEdit,
});

function startEdit(pos: CellPos, initialText?: string): boolean {
  if (!editor.canEdit(pos)) return false;
  const active = selection.value.active;
  if (active?.row !== pos.row || active.col !== pos.col)
    setSelection(clickCell(selection.value, pos, NO_MODS));
  reveal(pos);
  return editor.start(pos, initialText);
}

/**
 * After a commit or cancel the grid takes focus back; Tab and Shift+Tab move on as they do outside an edit. After
 * a blur focus has gone somewhere the user chose, so it stays there.
 */
function finishEdit(step: EditMove): void {
  if (step === 'blur') return;
  if (step !== 'none') {
    const next = move(selection.value, { kind: 'tab', forward: step === 'next' }, false, bounds());
    setSelection(next);
    if (next.active) reveal(next.active);
  }
  viewport.value?.focus();
}

// An edit is tied to a row index and a column: when the source, its columns or the rows shown change under it,
// that index may name another record, so the edit is dropped.
watch(
  () => [props.source, displayColumns.value.map((laid) => laid.key).join('\u0000'), totalRows.value],
  () => editor.cancel(),
);

// An `editor-<column key>` slot (database 1.x §3.3) replaces the built-in editor for its column; the grid keeps
// everything else. Its commit and finish act only while their own edit is open, so only the first one counts and a
// stale slot can't finish the next edit.
const editorSlotProps = computed<EditorSlotProps | null>(() => {
  const target = editor.editing.value;
  if (!target || !slots[`editor-${target.column.key}`]) return null;
  const open = () => editor.editing.value === target;
  return {
    row: target.row,
    column: target.column,
    value: target.value,
    initialText: target.initialText,
    labels: labels.value,
    commit: (value, step) => {
      if (open()) editor.commit(value, step);
    },
    finish: (step) => {
      if (open()) editor.finish(step);
    },
    validate: (text) => {
      const result = validate(target.column, text, target.value);
      return result.ok ? result : { ok: false, message: errorText(result.error, labels.value) };
    },
  };
});

/** The selected cells for a bulk action; empty when the selection is too big to act on. */
const bulkCells = () => selectedCells(selection.value.ranges) ?? [];

/** Where the open editor sits: its pane, and its box inside that pane. */
const editorBox = computed(() => {
  const target = editor.editing.value;
  if (!target) return null;
  const top = target.row * rowHeight.value + rowShift.value;
  const pinnedCount = layout.value.pinned.length;
  if (target.col < pinnedCount) {
    const column = pinnedColumns.value[target.col];
    return column ? { pane: 'pinned', top, left: column.left, width: column.width } : null;
  }
  let left = 0;
  const scrolling = layout.value.scrolling;
  for (let i = 0; i < target.col - pinnedCount; i++) left += scrolling[i]?.width ?? 0;
  const width = scrolling[target.col - pinnedCount]?.width ?? 0;
  return { pane: 'scroll', top, left, width };
});

function setSelection(next: SelectionState): boolean {
  if (sameSelection(next, selection.value)) {
    selection.value = next;
    return false;
  }
  selection.value = next;
  emit('selection-change', {
    ranges: selectedRanges(next, displayColumns.value),
    active: next.active ? cellRef(next.active) : null,
  });
  return true;
}

const isSelected = (row: number, col: number) => isCellSelected(selection.value, row, col);
const isActive = (row: number, col: number) =>
  selection.value.active?.row === row && selection.value.active.col === col;
const rowSelected = (row: number) => isRowSelected(selection.value, row, displayColumns.value.length);

// Hiding, showing or reordering columns moves display positions: keep the active cell on its column.
watch(
  () => displayColumns.value.map((laid) => laid.key).join('\u0000'),
  (_, before) => {
    const active = selection.value.active;
    if (!active) return;
    const key = before.split('\u0000')[active.col];
    const col = displayColumns.value.findIndex((laid) => laid.key === key);
    setSelection(col < 0 ? EMPTY_SELECTION : clickCell(EMPTY_SELECTION, { row: active.row, col }, NO_MODS));
  },
);
watch(
  () => totalRows.value,
  () => setSelection(clampSelection(selection.value, bounds())),
);

const NO_MODS = { shift: false, mod: false };

/**
 * Scrolls the cell at `pos` into view through the viewport; the virtualizers follow the scroll. Vertically it
 * works in the full-size content (rowsOffset), which past the browser's height cap is taller than the canvas.
 */
function reveal(pos: CellPos): void {
  const el = viewport.value;
  if (!el) return;
  const top = headerHeight.value + pos.row * rowHeight.value;
  let left: number | null = null;
  let right: number | null = null;
  const pinnedCount = layout.value.pinned.length;
  if (pos.col >= pinnedCount) {
    left = frozenWidth.value;
    const scrolling = layout.value.scrolling;
    for (let i = 0; i < pos.col - pinnedCount; i++) left += scrolling[i]?.width ?? 0;
    right = left + (scrolling[pos.col - pinnedCount]?.width ?? 0);
  }
  const size = viewportSize();
  const offset = rowsOffset();
  const next = scrollIntoView(
    { scrollTop: offset, scrollLeft: el.scrollLeft, ...size },
    { top, bottom: top + rowHeight.value, left, right },
    { top: headerHeight.value, left: frozenWidth.value },
  );
  if (next.top !== offset) scrollToOffset(next.top);
  if (next.left !== el.scrollLeft) el.scrollLeft = next.left;
}

/** Set by Escape: the next Tab leaves the grid instead of moving the active cell. */
let tabLeaves = false;

function onKeydown(event: KeyboardEvent): void {
  // Keys aimed at a control inside the grid (a header button, a menu) belong to that control.
  if (event.target !== viewport.value) return;
  const action = gridKeyAction(event, platform);
  // Escape, then Tab or Shift+Tab, leaves the grid from any cell: Tab otherwise walks every cell (WP 3.6, A11Y-11).
  const leaving = tabLeaves && action?.type === 'move' && action.motion.kind === 'tab';
  // A bare modifier (Shift on its way to Shift+Tab) keeps the way out open.
  if (!['Shift', 'Control', 'Alt', 'Meta'].includes(event.key)) tabLeaves = action?.type === 'escape';
  if (!action || leaving) return;
  const state = selection.value;
  switch (action.type) {
    case 'move': {
      const next = move(state, action.motion, action.extend, bounds());
      // Tab past the last cell (Shift+Tab before the first) leaves the grid: no keyboard trap.
      if (
        action.motion.kind === 'tab' &&
        state.active &&
        next.active?.row === state.active.row &&
        next.active.col === state.active.col
      )
        return;
      event.preventDefault();
      setSelection(next);
      const corner = action.extend ? next.focus : next.active;
      if (corner) reveal(corner);
      return;
    }
    case 'select-all':
      event.preventDefault();
      setSelection(selectAll(state, bounds()));
      return;
    case 'escape': {
      const next = collapseSelection(state);
      // Nothing to collapse: Escape is the owner's (close a panel, leave the grid).
      if (sameSelection(next, state)) return;
      event.preventDefault();
      setSelection(next);
      return;
    }
    case 'delete': {
      if (props.readOnly) return;
      const rows = selectedWholeRows(state, displayColumns.value.length);
      if (rows.length) {
        event.preventDefault();
        emit('delete-rows', { rows });
      } else if (editor.clear(bulkCells())) event.preventDefault();
      return;
    }
    case 'edit':
      if (state.active && startEdit(state.active)) event.preventDefault();
      return;
    case 'type':
      // The character becomes the editor's first; the keydown is cancelled so it isn't typed twice.
      if (state.active && startEdit(state.active, action.text)) event.preventDefault();
      return;
    case 'open-cell':
      if (!state.active) return;
      event.preventDefault();
      emit('open-cell', cellRef(state.active));
      return;
    case 'copy':
      if (!state.ranges.length) return;
      event.preventDefault();
      copy('tsv', false);
      return;
    case 'paste':
      if (!state.active || !editor.canPaste(state.active)) return;
      event.preventDefault();
      void paste(state.active);
      return;
    case 'context-menu':
      event.preventDefault();
      void openMenuAtActive();
      return;
  }
}

/** Copy (WP 1.9 item 7): the owner formats the selected ranges and writes the clipboard. */
function copy(format: CopyFormat, includeHeaders: boolean): void {
  const ranges = selectedRanges(selection.value, displayColumns.value);
  if (ranges.length) emit('copy', { ranges, format, includeHeaders });
}

/** Paste (WP 1.9 item 7): the only time the grid reads the clipboard, and only its text. */
async function paste(at: CellPos): Promise<void> {
  const anchor = cellRef(at);
  let text: string;
  try {
    text = await navigator.clipboard.readText();
  } catch {
    // Clipboard access refused or unavailable: nothing to paste.
    return;
  }
  const { matrix } = parseClipboard(text);
  if (matrix.length) emit('paste', { anchor, matrix });
}

// The context menu (WP 1.9 item 9). The items are decided when the contextmenu event reaches the grid, before
// CommonContextMenu opens; with none, the event is cancelled and no menu opens.
const menuItems = shallowRef<GridMenuItem[]>([]);

function menuTarget(event: MouseEvent): GridTarget {
  const target = event.target;
  const active = selection.value.active;
  // The context-menu key and Shift+F10 aim at the focused grid itself: the active cell is the target.
  if (target === viewport.value) return active ? { kind: 'cell', ...cellRef(active) } : { kind: 'empty' };
  if (!(target instanceof Element)) return { kind: 'empty' };
  const header = target.closest<HTMLElement>('[role="columnheader"]')?.dataset['column'];
  if (header !== undefined) return { kind: 'header', column: header };
  const hit = hitTest(target);
  if (!hit) return { kind: 'empty' };
  if (hit.col === null) return { kind: 'gutter', row: hit.row };
  return { kind: 'cell', ...cellRef({ row: hit.row, col: hit.col }) };
}

/** The value behind a cell target, for "follow foreign key": only a non-NULL value has a row to open. */
function canFollow(target: GridTarget): boolean {
  if (target.kind !== 'cell') return false;
  const laid = displayColumns.value.find((column) => column.key === target.column);
  if (!laid?.column.foreignKey) return false;
  const value = props.source.getRow(target.row)?.[laid.index];
  return value !== null && value !== undefined;
}

function onContextmenu(event: MouseEvent): void {
  const target = menuTarget(event);
  const owner = props.contextMenu?.(target) ?? [];
  const builtin = builtinItems(target, {
    labels: labels.value,
    platform,
    hasSelection: selection.value.ranges.length > 0,
    canFollow: canFollow(target),
    copy,
    selectColumn: (column) => onSelectColumn(column, false),
    follow: (row, column) => emit('follow-fk', { row, column }),
    // A read-only grid has nothing to edit: its menu shows no editing items at all (C2 gap 15).
    editing: props.readOnly ? undefined : editingMenu(target),
  });
  menuItems.value = menuFor(owner, builtin);
  if (!menuItems.value.length) event.preventDefault();
}

let pendingEdit: CellPos | null = null;
function onMenuClosed(): void {
  viewport.value?.focus();
  const pos = pendingEdit;
  pendingEdit = null;
  if (pos) startEdit(pos);
}

function editingMenu(target: GridTarget) {
  const pos =
    target.kind === 'cell'
      ? { row: target.row, col: displayColumns.value.findIndex((laid) => laid.key === target.column) }
      : { row: -1, col: -1 };
  const cells = target.kind === 'cell' ? bulkCells() : [];
  return {
    readOnly: props.readOnly,
    canEdit: editor.canEdit(pos),
    canSetNull: editor.nullable(cells).length > 0,
    canSetDefault: editor.editable(cells).length > 0,
    // The editor opens once the menu has closed and handed focus back, so the menu's focus return can't close it.
    edit: () => (pendingEdit = pos),
    setNull: () => editor.setNull(bulkCells()),
    setDefault: () => editor.setDefault(bulkCells()),
    insertRow: () => {
      if (props.readOnly) return;
      if (target.kind === 'cell' || target.kind === 'gutter') emit('insert-row', { after: target.row });
    },
  };
}

/** Shift+F10: open the menu at the active cell, as a right-click there would. */
async function openMenuAtActive(): Promise<void> {
  const active = selection.value.active;
  const el = viewport.value;
  if (!el) return;
  let anchor: Element = el;
  if (active) {
    reveal(active);
    await nextTick();
    const key = displayColumns.value[active.col]?.key;
    anchor =
      el.querySelector(
        `[data-row="${active.row}"] [role="gridcell"][data-column="${CSS.escape(key ?? '')}"]`,
      ) ?? el;
  }
  const rect = anchor.getBoundingClientRect();
  anchor.dispatchEvent(
    new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      clientX: rect.left + Math.min(16, rect.width / 2),
      clientY: rect.top + rect.height,
    }),
  );
}

/** The cell or gutter under a pointer event, from the data attributes of the rendered rows. */
function hitTest(target: EventTarget | null): { row: number; col: number | null } | null {
  if (!(target instanceof Element)) return null;
  const rowEl = target.closest<HTMLElement>('[data-row]');
  if (!rowEl) return null;
  const row = Number(rowEl.dataset['row']);
  if (target.closest('[data-gutter]')) return { row, col: null };
  const key = target.closest<HTMLElement>('[role="gridcell"]')?.dataset['column'];
  const col = key === undefined ? -1 : displayColumns.value.findIndex((laid) => laid.key === key);
  return col < 0 ? null : { row, col };
}

let selecting = false;
function stopSelecting(): void {
  selecting = false;
  window.removeEventListener('pointerup', stopSelecting);
  window.removeEventListener('pointercancel', stopSelecting);
}

function onPointerdown(event: PointerEvent): void {
  const hit = hitTest(event.target);
  if (!hit) return;
  const mods = { shift: event.shiftKey, mod: hasMod(event, platform) };
  if (event.button === 2) {
    // A right-click inside the selection keeps it for the context menu; elsewhere it picks the cell or row.
    const inside =
      hit.col === null ? rowSelected(hit.row) : isCellSelected(selection.value, hit.row, hit.col);
    if (!inside)
      setSelection(
        hit.col === null
          ? selectRows(selection.value, hit.row, NO_MODS, bounds())
          : clickCell(selection.value, { row: hit.row, col: hit.col }, NO_MODS),
      );
    return;
  }
  if (event.button !== 0) return;
  if (hit.col === null) {
    setSelection(selectRows(selection.value, hit.row, mods, bounds()));
    return;
  }
  setSelection(clickCell(selection.value, { row: hit.row, col: hit.col }, mods));
  selecting = true;
  window.addEventListener('pointerup', stopSelecting);
  window.addEventListener('pointercancel', stopSelecting);
}

function onPointermove(event: PointerEvent): void {
  if (!selecting) return;
  const hit = hitTest(event.target);
  if (hit && hit.col !== null) setSelection(dragTo(selection.value, { row: hit.row, col: hit.col }));
}

function onSelectColumn(key: string, extend: boolean): void {
  const col = displayColumns.value.findIndex((laid) => laid.key === key);
  if (col < 0) return;
  setSelection(selectColumns(selection.value, col, { shift: extend, mod: false }, bounds()));
  viewport.value?.focus();
}

// Accessibility (WP 1.9 item 10). The focused scroll element is the grid; it points at the active cell with
// aria-activedescendant while that cell is rendered (a jump scrolls it in first). A row's pinned and scrolling
// parts are two ARIA rows with the same aria-rowindex: axe and the WAI-ARIA tree need gridcells inside a row
// element, and the panes keep them in separate DOM parents (aria-owns doesn't reparent them for axe). A part with
// no columns of its own is role="none" and carries no row attributes (WP 3.6, A11Y-1).
const gridId = useId();

const activeDescendant = computed(() => {
  const active = selection.value.active;
  if (!active) return undefined;
  if (!rows.value.some((row) => row.index === active.row && row.cells)) return undefined;
  const rendered =
    active.col < layout.value.pinned.length ||
    scrollingColumns.value.some((column) => column.pos === active.col);
  return rendered ? cellId(gridId, active.row, active.col) : undefined;
});

// Sort changes are announced when the owner applies them (the sort prop), not on the click that asked.
const announcement = ref('');
watch(
  () => props.sort,
  (sort, before) => {
    if (JSON.stringify(sort) === JSON.stringify(before)) return;
    const names = new Map(props.source.columns.value.map((column) => [column.key, column.name]));
    announcement.value = sortAnnouncement(sort, names, labels.value);
  },
);

// Per-column renderers: a `cell-<column key>` slot gets { value, row, column } and replaces CellView; an
// `editor-<column key>` slot gets EditorSlotProps and replaces the built-in editor.
const slots = defineSlots<
  Record<`cell-${string}`, (scope: { value: unknown; row: number; column: unknown }) => unknown> &
    Record<`editor-${string}`, (scope: EditorSlotProps) => unknown>
>();
const slotFor = (key: string) => slots[`cell-${key}`];

const px = (value: number) => `${value}px`;
</script>

<template>
  <div
    data-testid="grid.root"
    class="grid-root"
    :data-density="density"
    :style="{ '--grid-row-height': px(rowHeight), '--grid-header-height': px(headerHeight) }"
  >
    <GridContextMenu :items="menuItems" @closed="onMenuClosed">
      <div
        ref="viewport"
        data-testid="grid.viewport"
        role="grid"
        class="grid-viewport"
        tabindex="0"
        aria-multiselectable="true"
        :aria-label="labels.gridName"
        :aria-rowcount="totalRows + 1"
        :aria-colcount="displayColumns.length"
        :aria-activedescendant="activeDescendant"
        @keydown="onKeydown"
        @contextmenu="onContextmenu"
      >
        <div class="grid-canvas" :style="{ width: px(totalWidth), height: px(headerHeight + rowsHeight) }">
          <div
            data-part="header"
            class="grid-header"
            role="row"
            aria-rowindex="1"
            :style="{ width: px(totalWidth) }"
          >
            <div class="grid-frozen grid-header-frozen" :style="{ width: px(frozenWidth) }">
              <div
                v-if="showGutter"
                class="grid-gutter-head"
                aria-hidden="true"
                :style="{ width: px(gutterWidth) }"
              ></div>
              <HeaderCell
                v-for="column in pinnedColumns"
                :key="column.key"
                :column="column.column"
                :aria-colindex="ariaColIndex(column.pos)"
                :left="column.left"
                :width="column.width"
                :sort="sortIndicator(sort, column.key)"
                :labels="labels"
                @sort="onSort(column.key, $event)"
                @select="onSelectColumn(column.key, $event)"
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
                    :pinnable="pinnable"
                    :pinned="pinnedKeys.has(column.key)"
                    :labels="labels"
                    @hide="setVisible($event, false)"
                    @toggle="(key, visible) => setVisible(key, visible)"
                    @pin="setPinned"
                  />
                </template>
              </HeaderCell>
            </div>
            <div class="grid-header-scroll" :style="{ width: px(layout.scrollingWidth) }">
              <HeaderCell
                v-for="column in scrollingColumns"
                :key="column.key"
                :column="column.column"
                :aria-colindex="ariaColIndex(column.pos)"
                :left="column.left"
                :width="column.width"
                :sort="sortIndicator(sort, column.key)"
                :labels="labels"
                @sort="onSort(column.key, $event)"
                @select="onSelectColumn(column.key, $event)"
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
                    :pinnable="pinnable"
                    :pinned="pinnedKeys.has(column.key)"
                    :labels="labels"
                    @hide="setVisible($event, false)"
                    @toggle="(key, visible) => setVisible(key, visible)"
                    @pin="setPinned"
                  />
                </template>
              </HeaderCell>
            </div>
          </div>
          <div
            class="grid-body"
            :style="{ height: px(rowsHeight) }"
            @pointerdown="onPointerdown"
            @pointermove="onPointermove"
          >
            <div data-pane="pinned" class="grid-frozen grid-pane" :style="{ width: px(frozenWidth) }">
              <div class="grid-block" :style="blockStyle">
                <div
                  v-for="row in rows"
                  :key="row.index"
                  :role="pinnedColumns.length ? 'row' : 'none'"
                  class="grid-row"
                  :class="{
                    'is-alt': alternateRows && row.index % 2 === 1,
                    'is-inserted': row.overlay.inserted,
                    'is-deleted': row.overlay.deleted,
                  }"
                  :data-row="row.index"
                  :data-inserted="row.overlay.inserted ? '' : undefined"
                  :data-deleted="row.overlay.deleted ? '' : undefined"
                  :data-placeholder="row.cells ? undefined : ''"
                  :aria-rowindex="pinnedColumns.length ? ariaRowIndex(row.index) : undefined"
                  :aria-busy="pinnedColumns.length && !row.cells ? 'true' : undefined"
                  :style="{ transform: `translateY(${row.top}px)` }"
                >
                  <div
                    v-if="showGutter"
                    data-gutter
                    data-testid="grid.gutter"
                    aria-hidden="true"
                    class="grid-gutter"
                    :data-selected="rowSelected(row.index) ? '' : undefined"
                    :style="{ width: px(gutterWidth) }"
                  >
                    {{ row.overlay.inserted ? '+' : row.index + 1 }}
                  </div>
                  <template v-if="row.cells">
                    <div
                      v-for="column in pinnedColumns"
                      :id="
                        isActive(row.index, column.pos) ? cellId(gridId, row.index, column.pos) : undefined
                      "
                      :key="column.key"
                      role="gridcell"
                      data-testid="grid.cell"
                      class="grid-cell"
                      :data-column="column.key"
                      :aria-colindex="ariaColIndex(column.pos)"
                      :aria-selected="isSelected(row.index, column.pos)"
                      :data-active="isActive(row.index, column.pos) ? '' : undefined"
                      :data-row-bar="
                        column.pos === 0 && !showGutter && rowSelected(row.index) ? '' : undefined
                      "
                      :data-dirty="isDirty(row, column.key) ? '' : undefined"
                      :style="{ left: px(column.left), width: px(column.width) }"
                    >
                      <slot
                        v-if="slotFor(column.key)"
                        :name="`cell-${column.key}`"
                        :value="shown(row, column)"
                        :row="row.index"
                        :column="column.column"
                      />
                      <CellView
                        v-else
                        :value="shown(row, column)"
                        :column="column.column"
                        :null-text="nullText"
                      />
                      <button
                        v-if="column.column.foreignKey && shown(row, column) != null"
                        type="button"
                        tabindex="-1"
                        data-testid="grid.cell.followFk"
                        class="grid-follow"
                        :aria-label="labels.followForeignKey"
                        :title="labels.followForeignKey"
                        @pointerdown.stop
                        @click.stop="emit('follow-fk', { row: row.index, column: column.key })"
                      >
                        →
                      </button>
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
              <CellEditor
                v-if="editor.editing.value && editorBox?.pane === 'pinned'"
                :target="editor.editing.value"
                :labels="labels"
                :left="editorBox.left"
                :top="editorBox.top"
                :width="editorBox.width"
                @commit="editor.commit"
                @cancel="editor.cancel"
              >
                <template v-if="editorSlotProps" #default>
                  <slot :name="`editor-${editorSlotProps.column.key}`" v-bind="editorSlotProps" />
                </template>
              </CellEditor>
            </div>
            <div data-pane="scroll" class="grid-pane" :style="{ width: px(layout.scrollingWidth) }">
              <div class="grid-block" :style="blockStyle">
                <div
                  v-for="row in rows"
                  :key="row.index"
                  :role="scrollingColumns.length ? 'row' : 'none'"
                  class="grid-row"
                  :class="{
                    'is-alt': alternateRows && row.index % 2 === 1,
                    'is-inserted': row.overlay.inserted,
                    'is-deleted': row.overlay.deleted,
                  }"
                  :data-row="row.index"
                  :data-inserted="row.overlay.inserted ? '' : undefined"
                  :data-deleted="row.overlay.deleted ? '' : undefined"
                  :data-placeholder="row.cells ? undefined : ''"
                  :aria-rowindex="scrollingColumns.length ? ariaRowIndex(row.index) : undefined"
                  :aria-busy="scrollingColumns.length && !row.cells ? 'true' : undefined"
                  :style="{ transform: `translateY(${row.top}px)` }"
                >
                  <template v-if="row.cells">
                    <div
                      v-for="column in scrollingColumns"
                      :id="
                        isActive(row.index, column.pos) ? cellId(gridId, row.index, column.pos) : undefined
                      "
                      :key="column.key"
                      role="gridcell"
                      data-testid="grid.cell"
                      class="grid-cell"
                      :data-column="column.key"
                      :aria-colindex="ariaColIndex(column.pos)"
                      :aria-selected="isSelected(row.index, column.pos)"
                      :data-active="isActive(row.index, column.pos) ? '' : undefined"
                      :data-row-bar="
                        column.pos === 0 && !showGutter && rowSelected(row.index) ? '' : undefined
                      "
                      :data-dirty="isDirty(row, column.key) ? '' : undefined"
                      :style="{ left: px(column.left), width: px(column.width) }"
                    >
                      <slot
                        v-if="slotFor(column.key)"
                        :name="`cell-${column.key}`"
                        :value="shown(row, column)"
                        :row="row.index"
                        :column="column.column"
                      />
                      <CellView
                        v-else
                        :value="shown(row, column)"
                        :column="column.column"
                        :null-text="nullText"
                      />
                      <button
                        v-if="column.column.foreignKey && shown(row, column) != null"
                        type="button"
                        tabindex="-1"
                        data-testid="grid.cell.followFk"
                        class="grid-follow"
                        :aria-label="labels.followForeignKey"
                        :title="labels.followForeignKey"
                        @pointerdown.stop
                        @click.stop="emit('follow-fk', { row: row.index, column: column.key })"
                      >
                        →
                      </button>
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
              <CellEditor
                v-if="editor.editing.value && editorBox?.pane === 'scroll'"
                :target="editor.editing.value"
                :labels="labels"
                :left="editorBox.left"
                :top="editorBox.top"
                :width="editorBox.width"
                @commit="editor.commit"
                @cancel="editor.cancel"
              >
                <template v-if="editorSlotProps" #default>
                  <slot :name="`editor-${editorSlotProps.column.key}`" v-bind="editorSlotProps" />
                </template>
              </CellEditor>
            </div>
          </div>
        </div>
      </div>
    </GridContextMenu>
    <div data-testid="grid.announcer" class="grid-sr-only" role="status" aria-live="polite">
      {{ announcement }}
    </div>
  </div>
</template>

<style scoped>
.grid-root {
  position: relative;
  height: 100%;
  min-height: 0;
  font-family: var(--suite-grid-font-family, var(--suite-font-mono));
  font-size: var(--suite-grid-font-size, 12px);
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

/* Focused before any cell is active, the grid itself shows the focus ring; once a cell is active, that cell's
   ring is the indicator (WP 3.6, A11Y-12). */
.grid-viewport:focus-visible:not([aria-activedescendant]) {
  outline: 2px solid var(--grid-active-cell);
  outline-offset: -2px;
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
  border-bottom: 1px solid var(--border);
}

.grid-frozen {
  position: sticky;
  left: 0;
  z-index: 1;
  flex: none;
  background: var(--background);
}

/* The frozen block's edge against the scrolling columns: cells have no vertical borders. Drawn over the rows (it comes
   after them) and inside the block, so it never shifts a column. */
.grid-frozen::after {
  content: '';
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  width: 1px;
  background: var(--border);
  pointer-events: none;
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
}

.grid-body {
  display: flex;
  user-select: none;
}

.grid-pane {
  position: relative;
  flex: none;
  height: 100%;
  contain: strict;
}

.grid-block {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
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

/* The edit-state overlay (03 §9): each state has a non-colour sign too — a corner marker on dirty cells, a "+"
   in the gutter of inserted rows, strike-through on deleted rows. */
.grid-row.is-inserted {
  background: var(--grid-inserted);
}

.grid-row.is-deleted {
  background: var(--grid-deleted);
}

.grid-cell[data-dirty] {
  background: var(--grid-dirty);
}

/* The corner marker is a pseudo-element: an element (or a v-if placeholder) per cell costs every scrolled frame. */
.grid-cell[data-dirty]::after {
  content: '';
  position: absolute;
  top: 0;
  right: 0;
  width: 0;
  height: 0;
  border-top: 7px solid color-mix(in oklab, var(--grid-dirty), var(--foreground) 45%);
  border-left: 7px solid transparent;
}

.grid-cell {
  position: absolute;
  top: 0;
  bottom: 0;
  display: flex;
  align-items: center;
  padding: 0 8px;
  overflow: hidden;
  white-space: nowrap;
}

.grid-cell[aria-selected='true'] {
  background: var(--grid-selection);
}

/* The selected row's bar, for a whole selected row only (never a partial selection): on the gutter while it shows,
   else on the first column's cell. */
.grid-gutter[data-selected],
.grid-cell[data-row-bar] {
  box-shadow: inset 2px 0 0 var(--grid-selection-border);
}

.grid-cell[data-active] {
  box-shadow: inset 0 0 0 2px var(--grid-active-cell);
}

.grid-cell[data-row-bar][data-active] {
  box-shadow:
    inset 0 0 0 2px var(--grid-active-cell),
    inset 2px 0 0 var(--grid-selection-border);
}

.grid-gutter[data-selected] {
  color: var(--foreground);
  background: var(--grid-selection);
}

.grid-sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}

/* The arrow is a text glyph, not an icon component or SVG: elements per row cost every scrolled frame. */
.grid-follow {
  display: inline-flex;
  font-size: calc(11em / 12);
  line-height: 1;
  flex: none;
  align-items: center;
  justify-content: center;
  /* 16 px at the default font; the button grows with the grid font. */
  width: calc(16em / 11);
  height: calc(16em / 11);
  margin-left: 4px;
  padding: 0;
  color: var(--muted-foreground);
  background: transparent;
  border: 0;
  border-radius: 3px;
}

.grid-follow:hover {
  color: var(--foreground);
  background: var(--grid-row-hover);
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
  color: var(--text-3);
  font-variant-numeric: tabular-nums;
  background: var(--grid-header);
}
</style>

<style>
/* Cell values (CellView). Not scoped: CellView is a functional component that renders inside the grid. */
.grid-root .grid-value {
  flex: 1 1 auto;
  min-width: 0;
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

.grid-root .grid-row.is-deleted .grid-value,
.grid-root .grid-row.is-deleted .grid-gutter {
  text-decoration: line-through;
}

.grid-root .grid-value.is-null {
  flex: none;
  max-width: 100%;
  padding: 0 4px;
  font-size: calc(10em / 12);
  font-weight: 600;
  /* 14 px at the default font; the badge grows with the grid font. */
  line-height: 1.4;
  color: var(--grid-null);
  border: 1px solid var(--grid-gridline);
  border-radius: 3px;
}

.grid-root .grid-value.is-null.align-right {
  margin-left: auto;
}

.grid-root .grid-value.is-boolean,
.grid-root .grid-value.is-binary,
.grid-root .grid-value.is-large {
  color: var(--muted-foreground);
}
</style>
