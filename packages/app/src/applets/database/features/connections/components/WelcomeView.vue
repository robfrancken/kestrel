<script setup lang="ts">
import type { ConnectionConfig } from '@suite/contracts';
import { CommonButton } from '@suite/ui-kit';
import { computed, defineAsyncComponent, nextTick, onMounted, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { useConnectionsStore } from '#app/shell/stores/connections';
import { inProjectScope, useProjectScope } from '#app/shared/composables/project-scope';
import { useCore, useShell } from '#app/shell/use-shell';
import { connectionActions } from '../composables/actions';
import { useProjectSections } from '../composables/projects';
import { layoutTree, useConnectionsTreeStore, type DropPosition, type TreeRow } from '../stores/tree';
import { useConnectionsUiStore } from '../stores/ui';
import ConnectionTree from './ConnectionTree.vue';
import ConnectionsOverlay from './ConnectionsOverlay.vue';
import FirstRun from './start/FirstRun.vue';
import ImportNotice from './start/ImportNotice.vue';
import ProposalNotices from './start/ProposalNotices.vue';
import StartHeader from './start/StartHeader.vue';
import { LINK } from './start/styles';

// The database applet's start page (WP 1.11 scope item 1, spec 03 §4; UI design pass UI-4a and UI-21, board NebList):
// the window's Project's databases (UI-19) as cards, under a page header with "Find a database", with a quiet card when other apps
// have connections to bring in, and one at the top for each connection a coding agent proposed (2.84.0). With no
// connections and no groups it is the first run instead. While the connection
// form is open, the form is the page (board NebAdd). It also hosts the feature's dialogs while no connection is open.
const ConnectionForm = defineAsyncComponent(() => import('./ConnectionForm.vue'));

const ctx = useShell();
const core = useCore();
const { t } = useI18n();
const store = useConnectionsStore();
const tree = useConnectionsTreeStore();
const ui = useConnectionsUiStore();
const actions = connectionActions(ctx);
const now = shallowRef(new Date());
const projects = useProjectSections(core);
const engineNames = shallowRef<ReadonlyMap<string, string> | null>(null);

// A Project is a workspace (UI design pass principle 9, UI-19): with one open, the page lists its databases, flat (the
// user's groups belong to no Project); under No project, those linked to no Project, in their groups; with the
// Projects lab off, every one.
const scope = useProjectScope();
const scopedProject = computed(() => {
  const current = scope.value;
  return current.kind === 'project' ? (projects.value.find((p) => p.id === current.projectId) ?? null) : null;
});
const listed = (connection: ConnectionConfig): boolean =>
  inProjectScope(
    scope.value,
    projects.value.filter((p) => p.connectionIds.includes(connection.id)).map((p) => p.id),
  );
const shown = computed(() => store.connections.filter(listed));
const rows = computed(() =>
  layoutTree(store.connections, scope.value.kind === 'project' ? [] : store.groups, tree.collapsed, {
    query: tree.query,
    listed,
  }),
);
const isEmpty = computed(() => store.connections.length === 0 && store.groups.length === 0);
const groupChoices = computed(() => [...store.groups].sort((a, b) => a.name.localeCompare(b.name)));

/** "3 databases in shop." with a Project open, else "4 saved connections.": what the list holds. */
const summary = computed(() => {
  const count = shown.value.length;
  return scopedProject.value
    ? t('connections.welcome.summaryProject', { count, project: scopedProject.value.name }, count)
    : t('connections.welcome.summary', { count }, count);
});

// The form is a page, not a dialog: closing it gives focus back to what opened it, as the dialog did, or else to Add a
// database.
let opener: string | null = null;
watch(
  () => ui.form !== null,
  async (open) => {
    if (open) {
      opener =
        document.activeElement instanceof HTMLElement
          ? (document.activeElement.dataset['testid'] ?? null)
          : null;
      return;
    }
    await nextTick();
    const back = opener === null ? null : document.querySelector(`[data-testid="${CSS.escape(opener)}"]`);
    opener = null;
    (back instanceof HTMLElement
      ? back
      : document.querySelector<HTMLElement>('[data-testid="connections.welcome.new"]')
    )?.focus();
  },
);

onMounted(() => {
  now.value = new Date();
  // PERF-1 measures cold start up to this mark: the first frame where the welcome view takes input (04 §6).
  if (performance.getEntriesByName('welcome-interactive').length === 0)
    requestAnimationFrame(() => performance.mark('welcome-interactive'));
  void tree.load(core).catch(() => undefined);
  void core.drivers
    .list()
    .then((drivers) => (engineNames.value = new Map(drivers.map((d) => [d.engine, d.displayName]))))
    .catch(() => (engineNames.value = new Map()));
});

const open = (connectionId: string): void => {
  void ctx.commands.execute('connections.open', { connectionId }).catch(() => undefined);
};
const edit = (connectionId: string): void => void ctx.commands.execute('connections.edit', { connectionId });
const clearFilters = (): void => {
  tree.query = '';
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
    <ConnectionForm v-if="ui.form" />
    <FirstRun v-else-if="isEmpty" />
    <div v-else class="page-panel flex flex-col gap-5 self-start pt-7 pb-14">
      <StartHeader :summary="summary" />
      <ProposalNotices />
      <ConnectionTree
        :rows="rows"
        :groups="groupChoices"
        :actions="actions"
        :engine-names="engineNames"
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
            :class="[LINK, 'ms-2']"
            data-testid="connections.tree.noMatches.clear"
            @click="clearFilters"
            >{{ t('connections.welcome.clearFilters') }}</CommonButton
          >
          <CommonButton
            variant="ghost"
            :class="[LINK, 'ms-2']"
            data-testid="connections.tree.noMatches.new"
            @click="create()"
            >{{ t('connections.welcome.new') }}</CommonButton
          >
        </p>
      </ConnectionTree>
      <ImportNotice />
    </div>
    <ConnectionsOverlay />
  </div>
</template>
