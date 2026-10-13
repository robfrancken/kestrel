<script setup lang="ts">
import {
  CommonButton,
  CommonDropdownMenu,
  CommonDropdownMenuContent,
  CommonDropdownMenuItem,
  CommonDropdownMenuSeparator,
  CommonDropdownMenuSub,
  CommonDropdownMenuSubContent,
  CommonDropdownMenuSubTrigger,
  CommonDropdownMenuTrigger,
} from '@suite/ui-kit';
import { ChevronDown, ChevronRight, Folder, MoreHorizontal } from '@lucide/vue';
import { computed, nextTick, shallowRef, useId } from 'vue';
import { useI18n } from 'vue-i18n';

import ConnectionColorDot from '../../../../../shared/components/ConnectionColorDot.vue';
import EngineIcon from '../../../../../shared/components/EngineIcon.vue';
import EnvironmentBadge from '../../../../../shared/components/EnvironmentBadge.vue';
import ErrorDialog from '../../../../../shared/components/ErrorDialog.vue';
import type { Failure } from '../../../../../shared/failure';
import type { ConnectionActions } from '../composables/actions';
import { relativeTime, targetOf } from '../composables/format';
import { useMenuEntries } from '../composables/menus';
import type { DropPosition, TreeRow } from '../stores/tree';

// The saved connections as a WAI-ARIA tree (spec 03 §9): arrows move, Right/Left expand and collapse, Enter
// connects, F2 edits or renames, Delete deletes, Shift+F10 or the context-menu key opens the row's menu. Rows drag
// onto groups (move inside) and onto connections (place before or after).
const props = defineProps<{
  rows: readonly TreeRow[];
  groups: readonly { id: string; name: string }[];
  actions: ConnectionActions;
  now: Date;
}>();
const emit = defineEmits<{
  open: [connectionId: string];
  edit: [connectionId: string];
  newConnection: [groupId: string];
  toggle: [groupId: string];
  drop: [target: TreeRow, position: DropPosition];
  dragStart: [row: TreeRow];
  dragEnd: [];
}>();
const { t } = useI18n();

const focusedId = shallowRef<string | null>(null);
const menuFor = shallowRef<string | null>(null);
const dropTarget = shallowRef<{ id: string; position: DropPosition } | null>(null);
const tabStop = computed(() =>
  props.rows.some((r) => r.id === focusedId.value) ? focusedId.value : (props.rows[0]?.id ?? null),
);

const menuFailure = shallowRef<Failure | null>(null);
const contextEntries = useMenuEntries(
  'connectionContext',
  (failure) => (menuFailure.value = failure),
  () =>
    menuFor.value !== null && props.rows.some((r) => r.kind === 'connection' && r.id === menuFor.value)
      ? { connectionId: menuFor.value }
      : undefined,
);

// A row is named by its label parts only, so its toggle and Actions buttons stay out of the name (1.0 audit SR-1).
const treeId = useId();
// Ids by row position: a connection or group id is not guaranteed to be free of spaces.
const partId = (index: number, part: string): string => `${treeId}-${index}-${part}`;
const labelledBy = (row: TreeRow, index: number): string =>
  row.kind === 'group'
    ? partId(index, 'name')
    : ['name', 'environment', 'target'].map((part) => partId(index, part)).join(' ');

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
      if (row.kind === 'group' && !row.expanded) emit('toggle', row.id);
      else go(index + 1);
      return;
    case 'ArrowLeft':
      if (row.kind === 'group' && row.expanded) emit('toggle', row.id);
      else {
        const parent = props.rows.slice(0, index).findLast((r) => r.kind === 'group' && r.depth < row.depth);
        if (parent) go(props.rows.indexOf(parent));
      }
      return;
    case 'Enter':
      event.preventDefault();
      return activate(row);
    case 'F2':
      event.preventDefault();
      if (row.kind === 'connection') emit('edit', row.id);
      else void props.actions.renameGroup(row.group);
      return;
    case 'Delete':
    case 'Backspace':
      event.preventDefault();
      if (row.kind === 'connection') void props.actions.remove(row.connection);
      else void props.actions.deleteGroup(row.group);
      return;
    case 'ContextMenu':
      event.preventDefault();
      menuFor.value = row.id;
      return;
    case 'F10':
      if (event.shiftKey) {
        event.preventDefault();
        menuFor.value = row.id;
      }
  }
}

function positionOf(event: Event, row: TreeRow): DropPosition {
  const el = event.currentTarget as HTMLElement;
  const height = el.getBoundingClientRect().height;
  const y = (event as MouseEvent).offsetY ?? 0;
  if (row.kind === 'group') return height > 0 && y < height / 4 ? 'before' : 'inside';
  return y <= height / 2 ? 'before' : 'after';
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
  <div role="tree" :aria-label="t('connections.tree.label')" class="grid" data-testid="connections.tree">
    <div
      v-for="(row, index) in rows"
      :key="row.id"
      role="treeitem"
      :aria-level="row.depth"
      :aria-expanded="row.kind === 'group' ? row.expanded : undefined"
      :aria-labelledby="labelledBy(row, index)"
      :tabindex="row.id === tabStop ? 0 : -1"
      draggable="true"
      class="group/row hover:bg-accent focus-visible:ring-ring flex h-[var(--suite-sidebar-row-height,24px)] min-w-0 cursor-default items-center gap-1.5 rounded pr-1 outline-none focus-visible:ring-2"
      :class="{
        'border-t-primary border-t-2': dropTarget?.id === row.id && dropTarget.position === 'before',
        'border-b-primary border-b-2': dropTarget?.id === row.id && dropTarget.position === 'after',
        'bg-accent': dropTarget?.id === row.id && dropTarget.position === 'inside',
      }"
      :style="{ paddingLeft: `${(row.depth - 1) * 16 + 4}px` }"
      :data-testid="`connections.tree.row.${row.id}`"
      @focus="focusedId = row.id"
      @keydown="onKey($event, row, index)"
      @dblclick="row.kind === 'connection' && emit('open', row.id)"
      @contextmenu.prevent="menuFor = row.id"
      @dragstart="onDragStart($event, row)"
      @dragover="onDragOver($event, row)"
      @dragleave="dropTarget = null"
      @drop="onDrop($event, row)"
      @dragend="onDragEnd"
    >
      <template v-if="row.kind === 'group'">
        <CommonButton
          variant="ghost"
          size="icon-xs"
          tabindex="-1"
          :aria-label="row.expanded ? t('connections.tree.collapse') : t('connections.tree.expand')"
          :data-testid="`connections.tree.toggle.${row.id}`"
          @click.stop="emit('toggle', row.id)"
        >
          <ChevronDown v-if="row.expanded" class="size-3.5" />
          <ChevronRight v-else class="size-3.5" />
        </CommonButton>
        <Folder class="text-muted-foreground size-3.5 shrink-0" />
        <span :id="partId(index, 'name')" class="truncate font-medium">{{ row.group.name }}</span>
      </template>
      <template v-else>
        <span class="w-5 shrink-0" />
        <EngineIcon :engine="row.connection.engine" :size="14" />
        <ConnectionColorDot :color="row.connection.color" :environment="row.connection.environment" />
        <span :id="partId(index, 'name')" class="truncate">{{ row.connection.name }}</span>
        <EnvironmentBadge
          :id="partId(index, 'environment')"
          :environment="row.connection.environment"
          class="h-4 px-1 text-[10px]"
        />
        <span
          :id="partId(index, 'target')"
          class="text-muted-foreground truncate text-xs"
          data-testid="connections.tree.target"
          >{{ targetOf(row.connection) }}</span
        >
        <span
          class="text-muted-foreground ml-auto shrink-0 text-xs"
          :title="row.connection.lastUsedAt ?? undefined"
          data-testid="connections.tree.lastUsed"
          >{{
            row.connection.lastUsedAt
              ? relativeTime(row.connection.lastUsedAt, now, t('connections.tree.justNow'))
              : t('connections.tree.neverUsed')
          }}</span
        >
      </template>
      <CommonDropdownMenu
        :open="menuFor === row.id"
        :modal="false"
        @update:open="(open: boolean) => setMenu(row.id, open)"
      >
        <CommonDropdownMenuTrigger as-child>
          <CommonButton
            variant="ghost"
            size="icon-xs"
            tabindex="-1"
            :class="row.kind === 'group' ? 'ml-auto' : ''"
            :aria-label="
              t('connections.tree.actions', {
                name: row.kind === 'group' ? row.group.name : row.connection.name,
              })
            "
            :data-testid="`connections.tree.menu.${row.id}`"
          >
            <MoreHorizontal class="size-3.5" />
          </CommonButton>
        </CommonDropdownMenuTrigger>
        <CommonDropdownMenuContent align="end" :data-testid="`connections.tree.menuContent.${row.id}`">
          <template v-if="row.kind === 'connection'">
            <template v-for="(entry, i) in contextEntries" :key="entry.key">
              <CommonDropdownMenuSeparator v-if="i > 0 && entry.group !== contextEntries[i - 1]?.group" />
              <CommonDropdownMenuItem
                :data-testid="`connections.tree.menuItem.${entry.command}`"
                @select="entry.run()"
                >{{ entry.label }}</CommonDropdownMenuItem
              >
            </template>
            <CommonDropdownMenuSeparator v-if="contextEntries.length > 0" />
            <CommonDropdownMenuItem
              data-testid="connections.tree.menuItem.duplicate"
              @select="actions.duplicate(row.id)"
              >{{ t('connections.tree.duplicate') }}</CommonDropdownMenuItem
            >
            <CommonDropdownMenuSub>
              <CommonDropdownMenuSubTrigger data-testid="connections.tree.menuItem.moveTo">{{
                t('connections.tree.moveTo')
              }}</CommonDropdownMenuSubTrigger>
              <CommonDropdownMenuSubContent>
                <CommonDropdownMenuItem
                  v-for="group in groups"
                  :key="group.id"
                  :disabled="row.connection.groupId === group.id"
                  :data-testid="`connections.tree.menuItem.moveTo.${group.id}`"
                  @select="actions.moveConnection(row.id, { kind: 'group', id: group.id }, 'inside')"
                  >{{ group.name }}</CommonDropdownMenuItem
                >
              </CommonDropdownMenuSubContent>
            </CommonDropdownMenuSub>
            <CommonDropdownMenuItem
              data-testid="connections.tree.menuItem.export"
              @select="actions.exportFile([row.id])"
              >{{ t('connections.tree.export') }}</CommonDropdownMenuItem
            >
            <CommonDropdownMenuSeparator />
            <CommonDropdownMenuItem
              variant="destructive"
              data-testid="connections.tree.menuItem.delete"
              @select="actions.remove(row.connection)"
              >{{ t('connections.tree.delete') }}</CommonDropdownMenuItem
            >
          </template>
          <template v-else>
            <CommonDropdownMenuItem
              data-testid="connections.tree.menuItem.newConnection"
              @select="emit('newConnection', row.id)"
              >{{ t('connections.tree.newConnectionHere') }}</CommonDropdownMenuItem
            >
            <CommonDropdownMenuItem
              data-testid="connections.tree.menuItem.newGroup"
              @select="actions.newGroup(row.id)"
              >{{ t('connections.tree.newSubgroup') }}</CommonDropdownMenuItem
            >
            <CommonDropdownMenuItem
              data-testid="connections.tree.menuItem.rename"
              @select="actions.renameGroup(row.group)"
              >{{ t('connections.tree.rename') }}</CommonDropdownMenuItem
            >
            <CommonDropdownMenuSeparator />
            <CommonDropdownMenuItem
              variant="destructive"
              data-testid="connections.tree.menuItem.deleteGroup"
              @select="actions.deleteGroup(row.group)"
              >{{ t('connections.tree.deleteGroup') }}</CommonDropdownMenuItem
            >
          </template>
        </CommonDropdownMenuContent>
      </CommonDropdownMenu>
    </div>
    <ErrorDialog v-model:failure="menuFailure" />
  </div>
</template>
