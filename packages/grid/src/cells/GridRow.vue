<script setup lang="ts">
import type { CellValue } from '@suite/contracts';
import { computed, type FunctionalComponent, type Slot } from 'vue';

import { ariaColIndex, ariaRowIndex, cellId } from '../a11y/aria';
import type { PlacedColumn } from '../columns';
import { overlayValue, type RowOverlay } from '../editing/overlay';
import { px } from '../metrics';
import { isCellSelected, isRowSelected, type SelectionState } from '../selection/model';
import type { GridEditState } from '../types';
import { formatCell } from './format';

// One row's part in a pane: the frozen pane's (gutter and pinned columns) or the scrolling pane's (WP 1.9 items 1
// and 2). A component of its own so a scroll frame renders only the rows that came into view: Vue skips a row whose
// props are unchanged, and every prop keeps its value while the row stays on screen and nothing about it changes.
// Pass values, not objects made per render, or every row renders every frame again.

const props = defineProps<{
  index: number;
  /** The row's offset inside the pane's block. */
  top: number;
  /** The source's row; an empty row for an inserted one; undefined while loading. */
  cells: readonly CellValue[] | undefined;
  overlay: RowOverlay;
  columns: readonly PlacedColumn[];
  /** The column the viewport's right edge cuts: its cells pad the hidden part (`--grid-cut`) to keep values in view. */
  cutKey?: string | null;
  /** The row-number gutter's width in this part, or 0 for none. */
  gutterWidth: number;
  /** Whether the grid shows a gutter at all: without one, a selected row's bar goes on its first column. */
  showGutter: boolean;
  selection: SelectionState;
  /** Visible columns in both panes, which a whole selected row spans. */
  columnCount: number;
  editState: GridEditState | undefined;
  alternate: boolean;
  nullText: string;
  followLabel: string;
  gridId: string;
  /**
   * The owner's `cell-<key>` slots by column key, the same object until one changes. A prop, not slots passed
   * down: a row's slots would be compiled as dynamic (the row sits in a v-for), and dynamic slots render the row
   * on every frame.
   */
  cellSlots: Readonly<Record<string, Slot>>;
}>();

const emit = defineEmits<{ 'follow-fk': [{ row: number; column: string }] }>();

/** What each rendered cell shows: its staged value where the overlay has one. */
const values = computed(() =>
  props.columns.map((column) =>
    overlayValue(props.editState, props.overlay, props.index, column.key, props.cells?.[column.index]),
  ),
);
/**
 * How each cell's value renders. Formatted here rather than in a component per cell: even a functional
 * component costs an instance and a render effect, and a fast scroll mounts a few dozen cells every frame.
 */
const formatted = computed(() =>
  values.value.map((value, i) => formatCell(value, props.columns[i]!.column, { nullText: props.nullText })),
);
const rowSelected = computed(() => isRowSelected(props.selection, props.index, props.columnCount));
const isActive = (pos: number) =>
  props.selection.active?.row === props.index && props.selection.active.col === pos;

/** Calls an owner's cell slot as this row renders, so what the slot reads is tracked here. */
const SlotCall: FunctionalComponent<{ render: Slot; scope: Record<string, unknown> }> = (call) =>
  call.render(call.scope);
</script>

<template>
  <div
    :role="columns.length ? 'row' : 'none'"
    class="grid-row"
    :class="{
      'is-alt': alternate && index % 2 === 1,
      'is-inserted': overlay.inserted,
      'is-deleted': overlay.deleted,
    }"
    :data-row="index"
    :data-inserted="overlay.inserted ? '' : undefined"
    :data-deleted="overlay.deleted ? '' : undefined"
    :data-placeholder="cells ? undefined : ''"
    :aria-rowindex="columns.length ? ariaRowIndex(index) : undefined"
    :aria-busy="columns.length && !cells ? 'true' : undefined"
    :style="{ transform: `translateY(${top}px)` }"
  >
    <div
      v-if="gutterWidth"
      data-gutter
      data-testid="grid.gutter"
      aria-hidden="true"
      class="grid-gutter"
      :data-selected="rowSelected ? '' : undefined"
      :style="{ width: px(gutterWidth) }"
    >
      {{ overlay.inserted ? '+' : index + 1 }}
    </div>
    <template v-if="cells">
      <div
        v-for="(column, i) in columns"
        :id="isActive(column.pos) ? cellId(gridId, index, column.pos) : undefined"
        :key="column.key"
        role="gridcell"
        data-testid="grid.cell"
        class="grid-cell"
        :data-column="column.key"
        :aria-colindex="ariaColIndex(column.pos)"
        :aria-selected="isCellSelected(selection, index, column.pos)"
        :data-active="isActive(column.pos) ? '' : undefined"
        :data-row-bar="column.pos === 0 && !showGutter && rowSelected ? '' : undefined"
        :data-dirty="overlay.dirty?.has(column.key) ? '' : undefined"
        :data-cut="column.key === cutKey ? '' : undefined"
        :style="{ left: px(column.left), width: px(column.width) }"
      >
        <SlotCall
          v-if="cellSlots[column.key]"
          :render="cellSlots[column.key]!"
          :scope="{ value: values[i], row: index, column: column.column }"
        />
        <span
          v-else
          data-cell
          class="grid-value"
          :class="[formatted[i]!.className, `align-${formatted[i]!.align}`]"
          >{{ formatted[i]!.text }}</span
        >
        <button
          v-if="column.column.foreignKey && values[i] != null"
          type="button"
          tabindex="-1"
          data-testid="grid.cell.followFk"
          class="grid-follow"
          :aria-label="followLabel"
          :title="followLabel"
          @pointerdown.stop
          @click.stop="emit('follow-fk', { row: index, column: column.key })"
        >
          →
        </button>
      </div>
    </template>
    <template v-else>
      <div
        v-for="column in columns"
        :key="column.key"
        class="grid-cell grid-skeleton"
        :style="{ left: px(column.left), width: px(column.width) }"
      ></div>
    </template>
  </div>
</template>

<style scoped>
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

/* The column the right edge cuts: the part past the edge is padding, so its values stay in view. */
.grid-cell[data-cut] {
  padding-right: calc(8px + var(--grid-cut, 0px));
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

/* The arrow is a text glyph, not an icon component or SVG: elements per row cost every scrolled frame. Its fallback
   font loads when the grid mounts (.grid-root::before in DataGrid.vue). */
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
