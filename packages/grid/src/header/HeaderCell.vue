<script setup lang="ts">
import { ArrowDown, ArrowUp, KeyRound, Link, ListFilter } from '@lucide/vue';
import { computed, onBeforeUnmount, ref, useId } from 'vue';

import type { GridLabels } from '../labels';
import type { GridColumn } from '../types';
import { detectPlatform, hasMod } from '../selection/keyboard';
import { resizedWidth } from './resize';
import type { SortIndicator } from './sort';

// One header cell (WP 1.9 items 3 and 4, §3): key icons, name and sort indicator on one line, the subtle type name
// on its own line below, so long names truncate later; click to sort,
// Shift+click to add to the sort, a filter button, a resize handle (double-click autosizes), drag to reorder and
// the column menu (the `menu` slot). It only emits: DataGrid owns the state.
const props = defineProps<{
  column: GridColumn;
  left: number;
  width: number;
  sort: SortIndicator | null;
  labels: GridLabels;
}>();
const emit = defineEmits<{
  sort: [additive: boolean];
  /** Mod+click: select the column (Mod+Shift+click extends the column selection). */
  select: [extend: boolean];
  filter: [];
  resize: [width: number, done: boolean];
  autosize: [];
  dragstart: [];
  drop: [side: 'before' | 'after'];
}>();

const platform = detectPlatform();
function onClick(event: MouseEvent): void {
  if (hasMod(event, platform)) emit('select', event.shiftKey);
  else emit('sort', event.shiftKey);
}

const resizing = ref(false);
let stopResize: (() => void) | null = null;

function startResize(event: PointerEvent): void {
  if (event.button !== 0) return;
  const startX = event.clientX;
  const startWidth = props.width;
  let width = startWidth;
  resizing.value = true;
  const move = (e: PointerEvent) => {
    width = resizedWidth(startWidth, startX, e.clientX);
    emit('resize', width, false);
  };
  const up = (e: PointerEvent) => {
    width = resizedWidth(startWidth, startX, e.clientX);
    stop();
    emit('resize', width, true);
  };
  // The browser took the pointer (a touch scroll, a system gesture): put the width back, emit nothing.
  const cancel = () => {
    stop();
    emit('resize', startWidth, false);
  };
  const stop = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', cancel);
    resizing.value = false;
    stopResize = null;
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', cancel);
  stopResize = stop;
}
onBeforeUnmount(() => stopResize?.());

function onDragStart(event: DragEvent): void {
  if (resizing.value) {
    event.preventDefault();
    return;
  }
  event.dataTransfer?.setData('text/plain', props.column.key);
  if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
  emit('dragstart');
}

function sideOf(event: DragEvent): 'before' | 'after' {
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
  return event.clientX < rect.left + rect.width / 2 ? 'before' : 'after';
}

// The header is named by its column's name and type only: its Filter, Column menu and Resize controls stay out of
// the name (1.0 audit SR-2).
const partId = useId();

const ariaSort = computed(() =>
  props.sort ? (props.sort.direction === 'asc' ? 'ascending' : 'descending') : undefined,
);
</script>

<template>
  <div
    data-testid="grid.header.cell"
    role="columnheader"
    class="grid-header-cell"
    :data-column="column.key"
    :aria-sort="ariaSort"
    :aria-labelledby="`${partId}-name ${partId}-type`"
    :draggable="!resizing"
    :style="{ left: `${left}px`, width: `${width}px` }"
    @click="onClick"
    @dragstart="onDragStart"
    @dragover.prevent
    @drop.prevent="emit('drop', sideOf($event))"
  >
    <div data-part="title" class="grid-header-title">
      <KeyRound
        v-if="column.isPrimaryKey"
        data-icon="primary-key"
        class="grid-header-icon"
        :size="11"
        :aria-label="labels.primaryKey"
      />
      <Link
        v-if="column.foreignKey"
        data-icon="foreign-key"
        class="grid-header-icon"
        :size="11"
        :aria-label="labels.foreignKey"
      />
      <span :id="`${partId}-name`" data-part="name" class="grid-header-name">{{ column.name }}</span>
      <span v-if="sort" class="grid-header-sort" :data-sort="sort.direction">
        <ArrowUp v-if="sort.direction === 'asc'" :size="11" aria-hidden="true" />
        <ArrowDown v-else :size="11" aria-hidden="true" />
        <span v-if="sort.position">{{ sort.position }}</span>
      </span>
      <span class="grid-header-actions">
        <button
          type="button"
          data-testid="grid.header.filter"
          class="grid-header-button"
          :aria-label="labels.filter"
          @click.stop="emit('filter')"
        >
          <ListFilter :size="12" aria-hidden="true" />
        </button>
        <slot name="menu" />
      </span>
    </div>
    <span :id="`${partId}-type`" data-part="type" class="grid-header-type">{{ column.typeName }}</span>
    <div
      data-testid="grid.header.resize"
      class="grid-header-resize"
      role="separator"
      aria-orientation="vertical"
      :aria-label="labels.resize"
      @pointerdown.stop="startResize"
      @click.stop
      @dblclick.stop="emit('autosize')"
    ></div>
  </div>
</template>

<style scoped>
.grid-header-cell {
  position: absolute;
  top: 0;
  bottom: 0;
  display: flex;
  flex-direction: column;
  justify-content: center;
  padding: 0 4px 0 8px;
  overflow: hidden;
  font-family: system-ui, sans-serif;
  white-space: nowrap;
  cursor: default;
  user-select: none;
  border-right: 1px solid var(--grid-gridline);
}

.grid-header-title {
  display: flex;
  gap: 4px;
  align-items: center;
  min-width: 0;
}

.grid-header-name {
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  font-weight: 600;
  text-overflow: ellipsis;
}

.grid-header-type {
  min-width: 0;
  overflow: hidden;
  font-size: calc(10em / 12);
  line-height: 1.3;
  /* Muted, but darker than --muted-foreground: 10 px text on the header needs 4.5:1 (axe, WP 1.9 item 10). */
  color: color-mix(in oklab, var(--muted-foreground) 70%, var(--foreground));
  text-overflow: ellipsis;
}

.grid-header-icon {
  flex: none;
  color: var(--muted-foreground);
}

.grid-header-sort {
  display: inline-flex;
  flex: none;
  align-items: center;
  font-size: calc(10em / 12);
  font-variant-numeric: tabular-nums;
}

.grid-header-actions {
  display: inline-flex;
  flex: none;
  /* The buttons sit at the end of the name line. */
  margin-left: auto;
  opacity: 0;
}

.grid-header-cell:hover .grid-header-actions,
.grid-header-actions:focus-within {
  opacity: 1;
}

.grid-header-resize {
  position: absolute;
  top: 0;
  /* Inside the cell: the cell clips its overflow, and the next cell would take the pointer there. */
  right: 0;
  bottom: 0;
  z-index: 1;
  width: 6px;
  cursor: col-resize;
  touch-action: none;
}

.grid-header-resize:hover {
  background: var(--grid-selection-border);
}
</style>

<style>
/* Shared with ColumnMenu's trigger, which renders inside this cell. */
.grid-header-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  padding: 0;
  color: var(--muted-foreground);
  background: transparent;
  border: 0;
  border-radius: 3px;
}

.grid-header-button:hover {
  color: var(--foreground);
  background: var(--grid-row-hover);
}
</style>
