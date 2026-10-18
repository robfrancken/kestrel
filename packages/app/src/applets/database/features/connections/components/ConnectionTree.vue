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
import type { ConnectionConfig, EnvironmentTag, SafeModeLevel } from '@suite/contracts';
import {
  ChevronDown,
  ChevronRight,
  Folder,
  Lock,
  MoreHorizontal,
  Plus,
  Route,
  ShieldCheck,
} from '@lucide/vue';
import { computed, nextTick, shallowRef, useId } from 'vue';
import { useI18n } from 'vue-i18n';

import EnvironmentBadge from '#app/shared/components/EnvironmentBadge.vue';
import ErrorDialog from '#app/shared/components/ErrorDialog.vue';
import type { Failure } from '#app/shared/failure';
import { homeAge } from '#app/shell/components/home/age';
import { useSettingsStore } from '#app/shell/stores/settings';
import type { ConnectionActions } from '../composables/actions';
import { effectiveSafety, whereOf } from '../composables/format';
import { useMenuEntries } from '../composables/menus';
import type { DropPosition, TreeRow } from '../stores/tree';
import EngineBadge from './EngineBadge.vue';
import { useCount } from './start/count';

// The saved connections as a WAI-ARIA tree (spec 03 §9) laid out in columns (start-page design): Name, Where, Safety,
// Last used. Arrows move, Right/Left expand and collapse, Enter connects (or toggles a group), F2 edits or renames,
// Delete deletes, Shift+F10 or the context-menu key opens the row's menu. A click on a connection's name or a double
// click on its row connects; a click on a group's header toggles it. Rows drag onto groups and "Not in a group" (move
// inside) and onto connections (place before or after). The column headers are for sighted users only: each row is
// named by its own text (1.0 audit SR-1), and a group's count and environments are its description.
const props = defineProps<{
  rows: readonly TreeRow[];
  groups: readonly { id: string; name: string }[];
  actions: ConnectionActions;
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
const settings = useSettingsStore();
const count = useCount();

/** The columns after the name; the header and every connection row share them. */
const COLUMNS = 'grid-cols-[minmax(0,1.3fr)_minmax(0,1.45fr)_148px_78px_28px]';
const SAFETY_TONE: Record<SafeModeLevel, string> = {
  off: 'text-text-3',
  confirmDestructive: 'text-text-2',
  confirmWrites: 'text-text-2',
  confirmAll: 'text-text-2',
  readOnly: 'text-env-testing-text',
};

const where = (c: ConnectionConfig): string =>
  whereOf(c, (address, host) => t('connections.home.via', { address, host }));
const safety = (c: ConnectionConfig): SafeModeLevel =>
  effectiveSafety(c, settings.settings['safety.defaultLevels']);
const lastUsed = (c: ConnectionConfig): string =>
  c.lastUsedAt
    ? homeAge(c.lastUsedAt, props.now, 'short', {
        now: t('shell.home.age.now'),
        yesterday: t('shell.home.age.yesterday'),
      })
    : t('connections.tree.neverUsed');
/** The TLS the connection insists on, if any: required, or with the certificate verified. */
const tls = (c: ConnectionConfig): string | null =>
  c.ssl.mode === 'require'
    ? t('connections.tree.tlsRequired')
    : c.ssl.mode === 'verify-ca' || c.ssl.mode === 'verify-full'
      ? t('connections.tree.tlsVerified')
      : null;
const summary = (row: { count: number; environments: EnvironmentTag[] }): string =>
  t('connections.tree.summary', {
    connections: count(row.count),
    environments: row.environments.map((e) => t(`shell.environment.${e}`)).join(', '),
  });
/** A connection's name lines up under its group's chevron; a nested group steps in. */
const indent = (row: TreeRow): string =>
  `${(row.kind === 'connection' ? Math.max(0, row.depth - 2) : row.depth - 1) * 16}px`;
const rowName = (row: TreeRow): string =>
  row.kind === 'group'
    ? row.group.name
    : row.kind === 'connection'
      ? row.connection.name
      : t('connections.tree.ungrouped');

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
  row.kind === 'connection'
    ? ['name', 'environment', 'target'].map((part) => partId(index, part)).join(' ')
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
      if (row.kind !== 'ungrouped') menuFor.value = row.id;
      return;
    case 'F10':
      if (event.shiftKey && row.kind !== 'ungrouped') {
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
  <div class="border-line bg-surface-1 overflow-hidden rounded-lg border">
    <div
      class="border-line text-text-3 grid h-[34px] items-center gap-3 border-b pr-2.5 pl-3.5 text-[calc(var(--suite-ui-font-size)*11.5/13)] font-medium"
      :class="COLUMNS"
      aria-hidden="true"
      data-testid="connections.tree.columns"
    >
      <span class="pl-9">{{ t('connections.tree.columns.name') }}</span>
      <span>{{ t('connections.tree.columns.where') }}</span>
      <span>{{ t('connections.tree.columns.safety') }}</span>
      <span class="text-right">{{ t('connections.tree.columns.lastUsed') }}</span>
      <span />
    </div>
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
        :draggable="row.kind !== 'ungrouped'"
        class="group/row border-line-faint text-text-2 focus-visible:ring-ring min-w-0 cursor-default border-t outline-none focus-visible:ring-2 focus-visible:ring-inset"
        :class="[
          row.kind === 'connection'
            ? `hover:bg-surface-3 grid h-10 items-center gap-3 pr-2.5 pl-3.5 ${COLUMNS}`
            : 'hover:bg-accent-soft flex h-9 items-center gap-2 pr-2.5 pl-2',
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
        @contextmenu.prevent="row.kind !== 'ungrouped' && (menuFor = row.id)"
        @dragstart="onDragStart($event, row)"
        @dragover="onDragOver($event, row)"
        @dragleave="dropTarget = null"
        @drop="onDrop($event, row)"
        @dragend="onDragEnd"
      >
        <template v-if="isHeader(row)">
          <span class="flex min-w-0 items-center gap-2" :style="{ paddingLeft: indent(row) }">
            <CommonButton
              variant="ghost"
              size="icon-xs"
              tabindex="-1"
              class="text-text-3"
              :aria-label="row.expanded ? t('connections.tree.collapse') : t('connections.tree.expand')"
              :data-testid="`connections.tree.toggle.${row.id}`"
              @click.stop="emit('toggle', row.id)"
            >
              <ChevronDown v-if="row.expanded" class="size-3.5" />
              <ChevronRight v-else class="size-3.5" />
            </CommonButton>
            <Folder v-if="row.kind === 'group'" class="text-text-3 size-3.5 shrink-0" aria-hidden="true" />
            <span
              :id="partId(index, 'name')"
              class="text-text truncate text-[calc(var(--suite-ui-font-size)*12.5/13)] font-semibold"
              >{{ rowName(row) }}</span
            >
          </span>
          <span
            class="text-text-3 text-xs tabular-nums"
            aria-hidden="true"
            data-testid="connections.tree.count"
            >{{ row.count }}</span
          >
          <span class="ml-1 flex gap-[3px]" aria-hidden="true" data-testid="connections.tree.environments">
            <span
              v-for="environment in row.environments"
              :key="environment"
              class="size-1.5 rounded-full"
              :style="{ background: `var(--env-${environment})` }"
            />
          </span>
          <span :id="partId(index, 'summary')" class="sr-only">{{ summary(row) }}</span>
          <span class="flex-1" />
          <CommonButton
            variant="ghost"
            size="icon-xs"
            tabindex="-1"
            class="text-text-3"
            :aria-label="t('connections.tree.newConnectionIn', { name: rowName(row) })"
            :title="t('connections.tree.newConnectionIn', { name: rowName(row) })"
            :data-testid="`connections.tree.add.${row.id}`"
            @click.stop="emit('newConnection', row.kind === 'group' ? row.id : undefined)"
          >
            <Plus class="size-3.5" />
          </CommonButton>
        </template>
        <template v-else>
          <span class="flex min-w-0 items-center gap-2" :style="{ paddingLeft: indent(row) }">
            <EngineBadge :engine="row.connection.engine" data-testid="connections.tree.engine" />
            <span class="ml-1 flex min-w-0 items-center gap-2">
              <span
                :id="partId(index, 'name')"
                class="text-text cursor-pointer truncate font-medium hover:underline"
                :data-testid="`connections.tree.name.${row.id}`"
                @click="emit('open', row.id)"
                >{{ row.connection.name }}</span
              >
              <EnvironmentBadge
                :id="partId(index, 'environment')"
                :environment="row.connection.environment"
                :color="row.connection.color"
              />
            </span>
          </span>
          <span class="text-text-3 flex min-w-0 items-center gap-1.5 text-xs">
            <Route
              v-if="(row.connection.ssh?.hops.length ?? 0) > 0"
              class="size-3 shrink-0"
              role="img"
              :aria-label="t('connections.tree.ssh')"
              data-testid="connections.tree.ssh"
            />
            <Lock
              v-if="tls(row.connection)"
              class="size-3 shrink-0"
              role="img"
              :aria-label="tls(row.connection) ?? undefined"
              data-testid="connections.tree.tls"
            />
            <span
              :id="partId(index, 'target')"
              class="truncate font-mono text-[calc(var(--suite-ui-font-size)*11.5/13)]"
              :title="where(row.connection)"
              data-testid="connections.tree.target"
              >{{ where(row.connection) }}</span
            >
          </span>
          <span
            class="flex min-w-0 items-center gap-1.5 text-xs"
            :class="SAFETY_TONE[safety(row.connection)]"
          >
            <ShieldCheck class="size-3 shrink-0" aria-hidden="true" />
            <span class="truncate" data-testid="connections.tree.safety">{{
              t(`connections.safety.${safety(row.connection)}`)
            }}</span>
          </span>
          <span
            class="text-text-3 text-right text-xs tabular-nums"
            :title="row.connection.lastUsedAt ?? undefined"
            data-testid="connections.tree.lastUsed"
            >{{ lastUsed(row.connection) }}</span
          >
        </template>
        <CommonDropdownMenu
          v-if="row.kind !== 'ungrouped'"
          :open="menuFor === row.id"
          :modal="false"
          @update:open="(open: boolean) => setMenu(row.id, open)"
        >
          <CommonDropdownMenuTrigger as-child>
            <CommonButton
              variant="ghost"
              size="icon-xs"
              tabindex="-1"
              class="text-text-3 opacity-0 group-focus-within/row:opacity-100 group-hover/row:opacity-100 data-[state=open]:opacity-100"
              :aria-label="t('connections.tree.actions', { name: rowName(row) })"
              :data-testid="`connections.tree.menu.${row.id}`"
              @click.stop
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
        <span v-else />
      </div>
      <ErrorDialog v-model:failure="menuFailure" />
    </div>
  </div>
</template>
