<script setup lang="ts">
import { CommonButton, CommonInput } from '@suite/ui-kit';
import { Download, FolderPlus, Plus, Search, Upload } from '@lucide/vue';
import { computed, onMounted, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import EmptyState from '../../../../../shared/components/EmptyState.vue';
import ErrorDialog from '../../../../../shared/components/ErrorDialog.vue';
import type { Failure } from '../../../../../shared/failure';
import ShortcutHint from '../../../../../shared/components/ShortcutHint.vue';
import { useConnectionsStore } from '../../../../../shell/stores/connections';
import { useCore, useShell } from '../../../../../shell/use-shell';
import { connectionActions } from '../composables/actions';
import { useMenuEntries } from '../composables/menus';
import { layoutTree, useConnectionsTreeStore, type DropPosition, type TreeRow } from '../stores/tree';
import ConnectionTree from './ConnectionTree.vue';
import ConnectionsOverlay from './ConnectionsOverlay.vue';
import ProjectSection from './ProjectSection.vue';
import RecentStrip from './RecentStrip.vue';

// The database applet's welcome view (WP 1.11 scope item 1, spec 03 §4): every saved connection, grouped, searchable, with
// recents and the actions on them. It also hosts the feature's dialogs while no connection is open.
const ctx = useShell();
const core = useCore();
const { t } = useI18n();
const store = useConnectionsStore();
const tree = useConnectionsTreeStore();
const actions = connectionActions(ctx);
const menuFailure = shallowRef<Failure | null>(null);
const welcomeEntries = useMenuEntries('welcomeActions', (failure) => (menuFailure.value = failure));
const now = shallowRef(new Date());

const rows = computed(() => layoutTree(store.connections, store.groups, tree.collapsed, tree.query));
const groupChoices = computed(() => [...store.groups].sort((a, b) => a.name.localeCompare(b.name)));

onMounted(() => {
  now.value = new Date();
  // PERF-1 measures cold start up to this mark: the first frame where the welcome view takes input (04 §6).
  if (performance.getEntriesByName('welcome-interactive').length === 0)
    requestAnimationFrame(() => performance.mark('welcome-interactive'));
  void tree.load(core).catch(() => undefined);
});

const open = (connectionId: string): void => {
  void ctx.commands.execute('connections.open', { connectionId }).catch(() => undefined);
};
const edit = (connectionId: string): void => void ctx.commands.execute('connections.edit', { connectionId });
const create = (groupId?: string): void =>
  void ctx.commands.execute('connections.new', groupId === undefined ? {} : { groupId });

function drop(target: TreeRow, position: DropPosition): void {
  const dragged = tree.dragging;
  tree.dragging = null;
  if (!dragged) return;
  if (dragged.kind === 'connection')
    void actions.moveConnection(
      dragged.id,
      { kind: target.kind, id: target.id },
      target.kind === 'group' ? 'inside' : position,
    );
  else if (target.kind === 'group') void actions.moveGroup(dragged.id, target.id, position);
}
</script>

<template>
  <div class="flex min-h-0 flex-1 justify-center overflow-auto p-6" data-testid="connections.welcome">
    <div class="flex w-full max-w-3xl flex-col gap-4">
      <header class="flex flex-wrap items-center gap-2">
        <h1 class="mr-auto text-lg font-semibold">{{ t('database.fullTitle') }}</h1>
        <CommonButton data-testid="connections.welcome.new" @click="create()">
          <Plus class="size-3.5" />{{ t('connections.welcome.new') }}
          <ShortcutHint command-id="connections.new" />
        </CommonButton>
        <CommonButton
          variant="outline"
          data-testid="connections.welcome.newGroup"
          @click="actions.newGroup()"
        >
          <FolderPlus class="size-3.5" />{{ t('connections.welcome.newGroup') }}
        </CommonButton>
        <CommonButton
          variant="outline"
          data-testid="connections.welcome.import"
          @click="actions.importFile()"
        >
          <Upload class="size-3.5" />{{ t('connections.welcome.import') }}
        </CommonButton>
        <CommonButton
          variant="outline"
          :disabled="store.connections.length === 0"
          data-testid="connections.welcome.export"
          @click="actions.exportFile(store.connections.map((c) => c.id))"
        >
          <Download class="size-3.5" />{{ t('connections.welcome.export') }}
        </CommonButton>
        <CommonButton
          v-for="entry in welcomeEntries"
          :key="entry.key"
          variant="outline"
          :data-testid="`connections.welcome.action.${entry.command}`"
          @click="entry.run()"
          >{{ entry.label }}</CommonButton
        >
      </header>

      <RecentStrip :connections="store.connections" @open="open" />
      <ProjectSection @open="open" />

      <div class="relative">
        <Search class="text-muted-foreground absolute top-1/2 left-2 size-3.5 -translate-y-1/2" />
        <CommonInput
          v-model="tree.query"
          class="pl-7"
          type="search"
          :placeholder="t('connections.welcome.search')"
          :aria-label="t('connections.welcome.search')"
          data-testid="connections.welcome.search"
        />
      </div>

      <EmptyState
        v-if="store.connections.length === 0 && store.groups.length === 0"
        :title="t('connections.welcome.emptyTitle')"
        :description="t('connections.welcome.emptyBody')"
      >
        <CommonButton data-testid="connections.welcome.emptyNew" @click="create()">{{
          t('connections.welcome.new')
        }}</CommonButton>
      </EmptyState>
      <p
        v-else-if="rows.length === 0"
        class="text-muted-foreground text-sm"
        data-testid="connections.tree.noMatches"
      >
        {{ t('connections.welcome.noMatches') }}
      </p>
      <ConnectionTree
        v-else
        :rows="rows"
        :groups="groupChoices"
        :actions="actions"
        :now="now"
        @open="open"
        @edit="edit"
        @new-connection="create"
        @toggle="(id) => tree.toggle(core, id)"
        @drag-start="(row) => (tree.dragging = { kind: row.kind, id: row.id })"
        @drag-end="tree.dragging = null"
        @drop="drop"
      />
    </div>
    <ConnectionsOverlay />
    <ErrorDialog v-model:failure="menuFailure" />
  </div>
</template>
