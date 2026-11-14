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
import { MoreHorizontal } from '@lucide/vue';
import { useI18n } from 'vue-i18n';

import type { Failure } from '#app/shared/failure';
import type { ConnectionActions } from '#app/applets/database/features/connections/composables/actions';
import { useMenuEntries } from '#app/applets/database/features/connections/composables/menus';
import type { TreeRow } from '#app/applets/database/features/connections/stores/tree';

// A list row's menu (the Actions button, right-click, Shift+F10 or the context-menu key): for a connection, the
// `connectionContext` contributions, then duplicate, move to group, export and delete; for a group, new connection,
// new group inside, rename and delete. The button shows while the row is hovered or focused, or the menu is open.
const props = defineProps<{
  row: Extract<TreeRow, { kind: 'connection' | 'group' }>;
  name: string;
  groups: readonly { id: string; name: string }[];
  actions: ConnectionActions;
}>();
const open = defineModel<boolean>('open', { required: true });
const emit = defineEmits<{ newConnection: [groupId: string]; failure: [failure: Failure] }>();
const { t } = useI18n();

const contextEntries = useMenuEntries(
  'connectionContext',
  (failure) => emit('failure', failure),
  () => (props.row.kind === 'connection' ? { connectionId: props.row.id } : undefined),
);
</script>

<template>
  <CommonDropdownMenu v-model:open="open" :modal="false">
    <CommonDropdownMenuTrigger as-child>
      <CommonButton
        variant="ghost"
        size="icon-xs"
        tabindex="-1"
        class="text-text-3 opacity-0 group-focus-within/row:opacity-100 group-hover/row:opacity-100 data-[state=open]:opacity-100"
        :aria-label="t('connections.tree.actions', { name })"
        :title="t('connections.tree.actions', { name })"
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
              >{{ group.name
              }}<span
                v-if="row.connection.groupId === group.id"
                class="text-text-3 ml-auto text-xs"
                :data-testid="`connections.tree.menuItem.moveTo.${group.id}.reason`"
                >{{ t('connections.tree.alreadyInGroup') }}</span
              ></CommonDropdownMenuItem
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
</template>
