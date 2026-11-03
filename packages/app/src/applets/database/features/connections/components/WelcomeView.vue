<script setup lang="ts">
import { CommonButton } from '@suite/ui-kit';
import { computed, onMounted, shallowRef, useId, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { useConnectionsStore } from '#app/shell/stores/connections';
import { useCore, useShell } from '#app/shell/use-shell';
import { connectionActions } from '../composables/actions';
import {
  layoutTree,
  matches,
  useConnectionsTreeStore,
  type DropPosition,
  type TreeFilter,
  type TreeRow,
} from '../stores/tree';
import ConnectionTree from './ConnectionTree.vue';
import ConnectionsOverlay from './ConnectionsOverlay.vue';
import ProjectSection from './ProjectSection.vue';
import FirstRun from './start/FirstRun.vue';
import ImportPanel from './start/ImportPanel.vue';
import KeyboardPanel from './start/KeyboardPanel.vue';
import RecentCards from './start/RecentCards.vue';
import StartFilter from './start/StartFilter.vue';
import StartHeader from './start/StartHeader.vue';
import { LINK } from './start/styles';

// The database applet's start page (WP 1.11 scope item 1, spec 03 §4; redesigned to the approved design of
// 2026-10-18): the header, search and the environment filter, "Jump back in", every saved connection in its groups, and
// a side column (This project, Bring your connections, Keyboard). With no connections and no groups it is the first
// run instead. It also hosts the feature's dialogs while no connection is open.
const ctx = useShell();
const core = useCore();
const { t } = useI18n();
const store = useConnectionsStore();
const tree = useConnectionsTreeStore();
const actions = connectionActions(ctx);
const now = shallowRef(new Date());
const listTitleId = useId();

const filter = computed<TreeFilter>(() => ({ query: tree.query, environment: tree.environment }));
const filtering = computed(() => tree.query.trim() !== '' || tree.environment !== null);
const rows = computed(() => layoutTree(store.connections, store.groups, tree.collapsed, filter.value));
const matching = computed(() => store.connections.filter((c) => matches(c, filter.value)).length);
const isEmpty = computed(() => store.connections.length === 0 && store.groups.length === 0);
const groupChoices = computed(() => [...store.groups].sort((a, b) => a.name.localeCompare(b.name)));

// An environment filter whose last connection went away would hide everything with no chip to undo it.
watch(
  () => tree.environment !== null && !store.connections.some((c) => c.environment === tree.environment),
  (gone) => {
    if (gone) tree.environment = null;
  },
  { immediate: true },
);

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
const clearFilters = (): void => {
  tree.query = '';
  tree.environment = null;
};
const create = (groupId?: string): void =>
  void ctx.commands.execute('connections.new', groupId === undefined ? {} : { groupId });

/** The last connection outside any group, other than `except`: dropping on "Not in a group" puts a connection after it. */
function lastUngrouped(except: string): string | undefined {
  const known = new Set(store.groups.map((g) => g.id));
  return store.connections
    .filter((c) => c.id !== except && (c.groupId === null || !known.has(c.groupId)))
    .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name))
    .at(-1)?.id;
}

function drop(target: TreeRow, position: DropPosition): void {
  const dragged = tree.dragging;
  tree.dragging = null;
  if (!dragged) return;
  if (target.kind === 'ungrouped') {
    const anchor = dragged.kind === 'connection' ? lastUngrouped(dragged.id) : undefined;
    if (anchor) void actions.moveConnection(dragged.id, { kind: 'connection', id: anchor }, 'after');
  } else if (dragged.kind === 'connection')
    void actions.moveConnection(
      dragged.id,
      { kind: target.kind, id: target.id },
      target.kind === 'group' ? 'inside' : position,
    );
  else if (target.kind === 'group') void actions.moveGroup(dragged.id, target.id, position);
}
</script>

<template>
  <div class="flex min-h-0 flex-1 overflow-auto" data-testid="connections.welcome">
    <FirstRun v-if="isEmpty" />
    <div v-else class="mx-auto flex w-full max-w-[1200px] flex-col gap-[22px] px-10 py-[26px]">
      <StartHeader />
      <StartFilter />
      <RecentCards v-if="!filtering" />
      <div class="flex flex-col items-start gap-6 lg:flex-row">
        <section :aria-labelledby="listTitleId" class="w-full min-w-0 flex-1">
          <div class="mb-3 flex h-[22px] items-center gap-2">
            <h2
              :id="listTitleId"
              class="m-0 text-[length:var(--suite-ui-font-size)] font-semibold"
              data-testid="connections.list.title"
            >
              {{ filtering ? t('connections.list.results') : t('connections.list.all') }}
            </h2>
            <span class="text-text-3 text-xs tabular-nums" data-testid="connections.list.count">{{
              filtering
                ? t('connections.list.count', { shown: matching, total: store.connections.length })
                : store.connections.length
            }}</span>
          </div>
          <ConnectionTree
            :rows="rows"
            :groups="groupChoices"
            :actions="actions"
            :now="now"
            @open="open"
            @edit="edit"
            @new-connection="create"
            @toggle="(id) => tree.toggle(core, id)"
            @drag-start="
              (row) => (tree.dragging = { kind: row.kind === 'group' ? 'group' : 'connection', id: row.id })
            "
            @drag-end="tree.dragging = null"
            @drop="drop"
          >
            <p class="text-text-3 m-0 px-4 py-7 text-center text-sm" data-testid="connections.tree.noMatches">
              {{ t('connections.welcome.noMatches') }}
              <CommonButton
                variant="ghost"
                :class="LINK"
                data-testid="connections.tree.noMatches.clear"
                @click="clearFilters"
                >{{ t('connections.welcome.clearFilters') }}</CommonButton
              >
              <CommonButton
                variant="ghost"
                :class="LINK"
                data-testid="connections.tree.noMatches.new"
                @click="create()"
                >{{ t('connections.welcome.new') }}</CommonButton
              >
            </p>
          </ConnectionTree>
        </section>
        <aside
          :aria-label="t('connections.welcome.aside')"
          class="flex w-full flex-none flex-col gap-3.5 lg:w-[300px]"
        >
          <ProjectSection @open="open" />
          <ImportPanel variant="side" />
          <KeyboardPanel />
        </aside>
      </div>
    </div>
    <ConnectionsOverlay />
  </div>
</template>
