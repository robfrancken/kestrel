<script setup lang="ts">
import type { EnvironmentTag } from '@suite/contracts';
import { CommonButton } from '@suite/ui-kit';
import { ChevronDown, ChevronRight, Plus } from '@lucide/vue';
import { computed, nextTick, shallowRef, useId } from 'vue';
import { useI18n } from 'vue-i18n';

import ErrorDialog from '#app/shared/components/ErrorDialog.vue';
import type { Failure } from '#app/shared/failure';
import type { ConnectionActions } from '../composables/actions';
import type { DropPosition, TreeRow } from '../stores/tree';
import { useCount } from './start/count';
import ConnectionCells from './tree/ConnectionCells.vue';
import TreeRowMenu from './tree/TreeRowMenu.vue';

// The saved connections as a WAI-ARIA tree (spec 03 §9), as calm rows over hairlines (UI-4a, board NebList): each
// Project's databases under its name, then the rest under "Not in a project" in the user's groups. Arrows move,
// Right/Left expand and collapse, Enter connects (or toggles a heading), F2 edits or renames, Delete deletes, Shift+F10
// or the context-menu key opens the row's menu. A click on a connection's name or a double click on its row connects;
// a click on a heading toggles it. Rows drag onto groups and "Not in a group" (move inside) and onto connections
// (place before or after); a Project's heading and "Not in a project" take no drops. Each row is named by its own text
// (1.0 audit SR-1), and a heading's count and environments are its description.
const props = defineProps<{
  rows: readonly TreeRow[];
  groups: readonly { id: string; name: string }[];
  actions: ConnectionActions;
  /** Engine display names by id (drivers.list). */
  engineNames: ReadonlyMap<string, string>;
  now: Date;
}>();
const emit = defineEmits<{
  open: [connectionId: string];
  edit: [connectionId: string];
  /** Undefined: outside any group. */
  newConnection: [groupId: string | undefined];
  toggle: [groupId: string];
  drop: [target: TreeRow, position: DropPosition];
  dragStart: [row: TreeRow];
  dragEnd: [];
}>();
const { t } = useI18n();
const count = useCount();

const summary = (row: { count: number; environments: EnvironmentTag[] }): string =>
  t('connections.tree.summary', {
    connections: count(row.count),
    environments: row.environments.map((e) => t(`shell.environment.${e}`)).join(', '),
  });
/** A connection lines up under its group's name; a nested group steps in. A Project's heading takes no step. */
const sectioned = computed(() => props.rows[0]?.kind === 'project');
const indent = (row: TreeRow): string => {
  const depth = row.depth - (sectioned.value ? 1 : 0);
  return `${(row.kind === 'connection' ? Math.max(0, depth - 2) : Math.max(0, depth - 1)) * 16}px`;
};
const rowName = (row: TreeRow): string => {
  switch (row.kind) {
    case 'project':
      return row.name;
    case 'unlinked':
      return t('connections.tree.unlinked');
    case 'group':
      return row.group.name;
    case 'ungrouped':
      return t('connections.tree.ungrouped');
    case 'connection':
      return row.connection.name;
  }
};

const focusedId = shallowRef<string | null>(null);
const menuFor = shallowRef<string | null>(null);
const dropTarget = shallowRef<{ id: string; position: DropPosition } | null>(null);
const tabStop = computed(() =>
  props.rows.some((r) => r.id === focusedId.value) ? focusedId.value : (props.rows[0]?.id ?? null),
);

const menuFailure = shallowRef<Failure | null>(null);

// A row is named by its label parts only, so its toggle and Actions buttons stay out of the name (1.0 audit SR-1).
const treeId = useId();
// Ids by row position: a connection or group id is not guaranteed to be free of spaces.
const partId = (index: number, part: string): string => `${treeId}-${index}-${part}`;
const labelledBy = (row: TreeRow, index: number): string =>
  row.kind === 'connection'
    ? ['name', 'about', 'target'].map((part) => partId(index, part)).join(' ')
    : partId(index, 'name');

const rowEl = (id: string): HTMLElement | null =>
  document.querySelector<HTMLElement>(`[data-testid="connections.tree.row.${CSS.escape(id)}"]`);

async function focusRow(id: string | undefined): Promise<void> {
  if (id === undefined) return;
  focusedId.value = id;
  await nextTick();
  rowEl(id)?.focus();
}

function activate(row: TreeRow): void {
  if (row.kind === 'connection') emit('open', row.id);
  else emit('toggle', row.id);
}

const isHeader = (row: TreeRow): row is Exclude<TreeRow, { kind: 'connection' }> => row.kind !== 'connection';
/** A Project's heading or "Not in a project": a section, not a group of the user's. */
const isSection = (row: TreeRow): boolean => row.kind === 'project' || row.kind === 'unlinked';
/** Rows with a menu: connections and the user's groups. */
const hasMenu = (row: TreeRow): row is Extract<TreeRow, { kind: 'connection' | 'group' }> =>
  row.kind === 'connection' || row.kind === 'group';

function onKey(event: KeyboardEvent, row: TreeRow, index: number): void {
  // Keys inside the row (its menu button) are the button's.
  if (event.target !== event.currentTarget) return;
  const go = (to: number): void => {
    event.preventDefault();
    void focusRow(props.rows[Math.max(0, Math.min(props.rows.length - 1, to))]?.id);
  };
  switch (event.key) {
    case 'ArrowDown':
      return go(index + 1);
    case 'ArrowUp':
      return go(index - 1);
    case 'Home':
      return go(0);
    case 'End':
      return go(props.rows.length - 1);
    case 'ArrowRight':
      if (isHeader(row) && !row.expanded) emit('toggle', row.id);
      else go(index + 1);
      return;
    case 'ArrowLeft':
      if (isHeader(row) && row.expanded) emit('toggle', row.id);
      else {
        const parent = props.rows.slice(0, index).findLast((r) => isHeader(r) && r.depth < row.depth);
        if (parent) go(props.rows.indexOf(parent));
      }
      return;
    case 'Enter':
      event.preventDefault();
      return activate(row);
    case 'F2':
      event.preventDefault();
      if (row.kind === 'connection') emit('edit', row.id);
      else if (row.kind === 'group') void props.actions.renameGroup(row.group);
      return;
    case 'Delete':
    case 'Backspace':
      event.preventDefault();
      if (row.kind === 'connection') void props.actions.remove(row.connection);
      else if (row.kind === 'group') void props.actions.deleteGroup(row.group);
      return;
    case 'ContextMenu':
      event.preventDefault();
      if (hasMenu(row)) menuFor.value = row.id;
      return;
    case 'F10':
      if (event.shiftKey && hasMenu(row)) {
        event.preventDefault();
        menuFor.value = row.id;
      }
  }
}

function positionOf(event: Event, row: TreeRow): DropPosition {
  const el = event.currentTarget as HTMLElement;
  const height = el.getBoundingClientRect().height;
  const y = (event as MouseEvent).offsetY ?? 0;
  if (row.kind === 'ungrouped') return 'inside';
  if (row.kind === 'group') return height > 0 && y < height / 4 ? 'before' : 'inside';
  return y <= height / 2 ? 'before' : 'after';
}

function onDragStart(event: DragEvent, row: TreeRow): void {
  event.dataTransfer?.setData('text/plain', row.id);
  if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
  emit('dragStart', row);
}

function onDragOver(event: DragEvent, row: TreeRow): void {
  if (isSection(row)) return;
  event.preventDefault();
  dropTarget.value = { id: row.id, position: positionOf(event, row) };
}

function onDrop(event: DragEvent, row: TreeRow): void {
  event.preventDefault();
  dropTarget.value = null;
  if (isSection(row)) return;
  emit('drop', row, positionOf(event, row));
}

function onDragEnd(): void {
  dropTarget.value = null;
  emit('dragEnd');
}

const setMenu = (id: string, open: boolean): void => {
  menuFor.value = open ? id : menuFor.value === id ? null : menuFor.value;
};
</script>

<template>
  <slot v-if="rows.length === 0" />
  <div
    v-else
    role="tree"
    :aria-label="t('connections.tree.label')"
    class="grid"
    data-testid="connections.tree"
  >
    <div
      v-for="(row, index) in rows"
      :key="row.id"
      role="treeitem"
      :aria-level="row.depth"
      :aria-expanded="isHeader(row) ? row.expanded : undefined"
      :aria-labelledby="labelledBy(row, index)"
      :aria-describedby="isHeader(row) ? partId(index, 'summary') : undefined"
      :tabindex="row.id === tabStop ? 0 : -1"
      :draggable="hasMenu(row)"
      class="group/row text-text-2 focus-visible:ring-ring flex min-w-0 cursor-default items-center outline-none focus-visible:ring-2 focus-visible:ring-inset"
      :class="[
        row.kind === 'connection'
          ? 'border-line-faint hover:bg-surface-3 h-14 gap-4 rounded-sm border-b px-2'
          : isSection(row)
            ? 'h-9 items-end gap-2 px-2 pb-1.5 not-first:mt-5'
            : 'border-line-faint hover:bg-surface-3 h-10 gap-2 border-b px-2',
        {
          'border-t-primary border-t-2': dropTarget?.id === row.id && dropTarget.position === 'before',
          'border-b-primary border-b-2': dropTarget?.id === row.id && dropTarget.position === 'after',
          'bg-accent-soft': dropTarget?.id === row.id && dropTarget.position === 'inside',
        },
      ]"
      :data-testid="`connections.tree.row.${row.id}`"
      @focus="focusedId = row.id"
      @keydown="onKey($event, row, index)"
      @click="isHeader(row) && emit('toggle', row.id)"
      @dblclick="row.kind === 'connection' && emit('open', row.id)"
      @contextmenu.prevent="hasMenu(row) && (menuFor = row.id)"
      @dragstart="onDragStart($event, row)"
      @dragover="onDragOver($event, row)"
      @dragleave="dropTarget = null"
      @drop="onDrop($event, row)"
      @dragend="onDragEnd"
    >
      <template v-if="isHeader(row)">
        <span class="flex min-w-0 items-center gap-1.5" :style="{ paddingLeft: indent(row) }">
          <span
            :id="partId(index, 'name')"
            :translate="row.kind === 'group' || row.kind === 'project' ? 'no' : undefined"
            class="truncate"
            :class="isSection(row) ? 'text-text-3 text-xs font-medium' : 'text-text font-medium'"
            >{{ rowName(row) }}</span
          >
          <CommonButton
            variant="ghost"
            size="icon-xs"
            tabindex="-1"
            class="text-text-3"
            :class="
              isSection(row) ? 'opacity-0 group-focus-within/row:opacity-100 group-hover/row:opacity-100' : ''
            "
            :aria-label="row.expanded ? t('connections.tree.collapse') : t('connections.tree.expand')"
            :title="row.expanded ? t('connections.tree.collapse') : t('connections.tree.expand')"
            :data-testid="`connections.tree.toggle.${row.id}`"
            @click.stop="emit('toggle', row.id)"
          >
            <ChevronDown v-if="row.expanded" class="size-3.5" />
            <ChevronRight v-else class="size-3.5" />
          </CommonButton>
        </span>
        <span :id="partId(index, 'summary')" class="sr-only">{{ summary(row) }}</span>
        <span class="flex-1" />
        <span
          v-if="!isSection(row)"
          class="text-text-3 text-xs tabular-nums"
          aria-hidden="true"
          data-testid="connections.tree.count"
          >{{ row.count }}</span
        >
        <CommonButton
          v-if="!isSection(row)"
          variant="ghost"
          size="icon-xs"
          tabindex="-1"
          class="text-text-3 opacity-0 group-focus-within/row:opacity-100 group-hover/row:opacity-100"
          :aria-label="t('connections.tree.newConnectionIn', { name: rowName(row) })"
          :title="t('connections.tree.newConnectionIn', { name: rowName(row) })"
          :data-testid="`connections.tree.add.${row.id}`"
          @click.stop="emit('newConnection', row.kind === 'group' ? row.id : undefined)"
        >
          <Plus class="size-3.5" />
        </CommonButton>
      </template>
      <ConnectionCells
        v-else
        :connection="row.connection"
        :engine-name="engineNames.get(row.connection.engine) ?? row.connection.engine"
        :now="now"
        :indent="indent(row)"
        :ids="{
          name: partId(index, 'name'),
          about: partId(index, 'about'),
          target: partId(index, 'target'),
        }"
        @open="emit('open', row.id)"
      />
      <TreeRowMenu
        v-if="hasMenu(row)"
        :open="menuFor === row.id"
        :row="row"
        :name="rowName(row)"
        :groups="groups"
        :actions="actions"
        @update:open="(open: boolean) => setMenu(row.id, open)"
        @new-connection="(groupId) => emit('newConnection', groupId)"
        @failure="(failure) => (menuFailure = failure)"
      />
    </div>
    <ErrorDialog v-model:failure="menuFailure" />
  </div>
</template>
