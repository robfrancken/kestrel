<script setup lang="ts">
import type { EnvironmentTag } from '@suite/contracts';
import { CommonButton, CommonCard } from '@suite/ui-kit';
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

// The saved connections as a WAI-ARIA tree (spec 03 §9), as a grid of cards under group headings (UI-21, board
// NebList): the connections the start page's scope shows (UI-19), in the user's groups. Arrows move: on a card they
// follow the grid as drawn, Left and Right along its line and Up and Down by column (the keyboard hunt of
// 2026-11-18); on a heading Up and Down step through the rows and Right/Left expand and collapse. Enter connects (or
// toggles a heading), F2 edits or renames, Delete deletes, Shift+F10 or the context-menu key opens the row's menu. A
// click on a connection's name or a double click on its row connects; a click on a heading toggles it. Rows drag onto
// groups and "Not in a group" (move inside) and onto connections (place before or after: the card's left or right
// half). Each row is named by its own text (1.0 audit SR-1), and a heading's count and environments are its
// description.
const props = defineProps<{
  rows: readonly TreeRow[];
  groups: readonly { id: string; name: string }[];
  actions: ConnectionActions;
  /**
   * Engine display names by id (drivers.list); null until the list arrives, when a card's engine line stays empty
   * rather than show the raw id. An engine the list doesn't name shows its id.
   */
  engineNames: ReadonlyMap<string, string> | null;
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
/** A nested group's heading steps in. */
const indent = (row: TreeRow): string => `${Math.max(0, row.depth - 1) * 16}px`;
const rowName = (row: TreeRow): string => {
  switch (row.kind) {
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

// The rows in blocks: a header alone, or a run of cards with a grid of its own, so a group's cards fill its width.
interface Block {
  key: string;
  cards: boolean;
  rows: { row: TreeRow; index: number }[];
}
const blocks = computed(() =>
  props.rows.reduce<Block[]>((list, row, index) => {
    const last = list.at(-1);
    if (row.kind === 'connection' && last?.cards) last.rows.push({ row, index });
    else list.push({ key: row.id, cards: row.kind === 'connection', rows: [{ row, index }] });
    return list;
  }, []),
);

// A row is named by its label parts only, so its toggle and Actions buttons stay out of the name (1.0 audit SR-1).
const treeId = useId();
// Ids by row position: a connection or group id is not guaranteed to be free of spaces.
const partId = (index: number, part: string): string => `${treeId}-${index}-${part}`;
/** The parts a connection's card is named by, in reading order. */
const cardIds = (index: number) => ({
  name: partId(index, 'name'),
  about: partId(index, 'about'),
  environment: partId(index, 'environment'),
  chips: partId(index, 'chips'),
  target: partId(index, 'target'),
});
const labelledBy = (row: TreeRow, index: number): string =>
  row.kind === 'connection' ? Object.values(cardIds(index)).join(' ') : partId(index, 'name');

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

/**
 * The run of cards `index` is in, as row positions, and how many cards its grid draws on one line: those level with
 * the first. Null for a heading.
 */
function cardRun(index: number): { indexes: number[]; columns: number } | null {
  const block = blocks.value.find((b) => b.cards && b.rows.some((r) => r.index === index));
  if (!block) return null;
  const indexes = block.rows.map((r) => r.index);
  const tops = block.rows.map(({ row }) => Math.round(rowEl(row.id)?.getBoundingClientRect().top ?? 0));
  const columns = Math.max(1, tops.filter((top) => top === tops[0]).length);
  return { indexes, columns };
}

/** Where an arrow goes from the card at `index`, along its grid; undefined stays put. */
function cardStep(
  key: string,
  index: number,
  run: { indexes: number[]; columns: number },
): number | undefined {
  const { indexes, columns } = run;
  const at = indexes.indexOf(index);
  const last = indexes.length - 1;
  const line = (position: number): number => Math.floor(position / columns);
  switch (key) {
    case 'ArrowRight':
      return at < last && line(at + 1) === line(at) ? indexes[at + 1] : undefined;
    case 'ArrowLeft':
      return at % columns > 0 ? indexes[at - 1] : undefined;
    case 'ArrowDown':
      // The card below; on a shorter last line, its last card; under the last line, the row after the grid.
      if (at + columns <= last) return indexes[at + columns];
      return line(at) < line(last) ? indexes[last] : (indexes[last] ?? index) + 1;
    case 'ArrowUp':
      // The card above; on the first line, the row before the grid (its heading).
      return at - columns >= 0 ? indexes[at - columns] : (indexes[0] ?? index) - 1;
  }
  return undefined;
}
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
  const run = row.kind === 'connection' ? cardRun(index) : null;
  if (run && ['ArrowDown', 'ArrowUp', 'ArrowRight'].includes(event.key)) {
    const to = cardStep(event.key, index, run);
    if (to === undefined) event.preventDefault();
    else go(to);
    return;
  }
  if (run && event.key === 'ArrowLeft') {
    const to = cardStep(event.key, index, run);
    if (to !== undefined) return go(to);
  }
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
  const { width, height } = el.getBoundingClientRect();
  const { offsetX: x = 0, offsetY: y = 0 } = event as MouseEvent;
  if (row.kind === 'ungrouped') return 'inside';
  if (row.kind === 'group') return height > 0 && y < height / 4 ? 'before' : 'inside';
  return x <= width / 2 ? 'before' : 'after';
}

function onDragStart(event: DragEvent, row: TreeRow): void {
  event.dataTransfer?.setData('text/plain', row.id);
  if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
  emit('dragStart', row);
}

function onDragOver(event: DragEvent, row: TreeRow): void {
  event.preventDefault();
  dropTarget.value = { id: row.id, position: positionOf(event, row) };
}

function onDrop(event: DragEvent, row: TreeRow): void {
  event.preventDefault();
  dropTarget.value = null;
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
    class="grid gap-3.5"
    data-testid="connections.tree"
  >
    <div
      v-for="block in blocks"
      :key="block.key"
      :class="block.cards ? 'grid grid-cols-[repeat(auto-fit,minmax(260px,1fr))] gap-3.5' : 'contents'"
    >
      <component
        :is="row.kind === 'connection' ? CommonCard : 'div'"
        v-for="{ row, index } in block.rows"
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
            ? 'relative items-stretch gap-0 p-4 hover:shadow-[0_0_0_1px_var(--input),0_1px_3px_var(--line-faint)]'
            : 'border-line-faint hover:bg-surface-3 relative col-span-full h-10 gap-2 border-b px-1',
          {
            'border-t-primary border-t-2':
              row.kind !== 'connection' && dropTarget?.id === row.id && dropTarget.position === 'before',
            'shadow-[-3px_0_0_var(--primary)]!':
              row.kind === 'connection' && dropTarget?.id === row.id && dropTarget.position === 'before',
            'shadow-[3px_0_0_var(--primary)]!':
              row.kind === 'connection' && dropTarget?.id === row.id && dropTarget.position === 'after',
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
              :translate="row.kind === 'group' ? 'no' : undefined"
              class="text-text truncate font-medium"
              >{{ rowName(row) }}</span
            >
            <CommonButton
              variant="ghost"
              size="icon-xs"
              tabindex="-1"
              class="text-text-3"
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
          <!-- The count ends the heading, in line with the cards' badges; its hover controls cover it. -->
          <span
            class="text-text-3 pe-3 text-xs tabular-nums group-focus-within/row:invisible group-hover/row:invisible"
            :class="{ invisible: menuFor === row.id }"
            aria-hidden="true"
            data-testid="connections.tree.count"
            >{{ row.count }}</span
          >
        </template>
        <ConnectionCells
          v-else
          :connection="row.connection"
          :engine-name="engineNames ? (engineNames.get(row.connection.engine) ?? row.connection.engine) : ''"
          :now="now"
          :ids="cardIds(index)"
          @open="emit('open', row.id)"
        />
        <!-- On a card, the ··· button sits at the right of the footer line; on a heading, + and ··· sit over its right
             end. -->
        <span
          v-if="hasMenu(row) || isHeader(row)"
          :class="
            row.kind === 'connection'
              ? 'absolute right-3 bottom-2'
              : 'absolute inset-y-0 right-1 flex items-center'
          "
        >
          <CommonButton
            v-if="isHeader(row)"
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
        </span>
      </component>
    </div>
    <ErrorDialog v-model:failure="menuFailure" />
  </div>
</template>
