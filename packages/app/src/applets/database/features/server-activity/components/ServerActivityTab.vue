<script setup lang="ts">
import { Activity, Check, Clock, RefreshCw, TriangleAlert } from '@lucide/vue';
import type { ObjectRef, ServerProcess } from '@suite/contracts';
import {
  CommonButton,
  CommonCard,
  CommonIconTile,
  CommonInput,
  CommonLabel,
  CommonNativeSelect,
  CommonNativeSelectOption,
  CommonPageHeader,
  CommonProgressRing,
  CommonStatTile,
  CommonStatusLine,
  CommonTabs,
  CommonTabsContent,
  CommonTabsList,
  CommonTabsTrigger,
  CommonToggle,
} from '@suite/ui-kit';
import { computed, onMounted, useId, useTemplateRef } from 'vue';
import { useI18n } from 'vue-i18n';

import EmptyState from '#app/shared/components/EmptyState.vue';
import ErrorBlock from '#app/shared/components/ErrorBlock.vue';
import { visibleControls } from '#app/shared/controls';
import { useConnectionsStore } from '#app/shell/stores/connections';
import type { TabOf } from '#app/shell/types';
import { useShell } from '#app/shell/use-shell';
import {
  copyQuery,
  explainProcess,
  killSession,
  openInQueryTab,
  whyNot,
  type RowAction,
} from '../composables/actions';
import { filterSessions } from '../composables/filters';
import {
  REFRESH_CHOICES,
  type ActivityView,
  type RefreshSeconds,
  type ServerActivityPayload,
} from '../composables/tab';
import { sessionRows, type SessionColumn } from '../composables/tree';
import { activityTab } from '../stores/activity';
import LocksList from './LocksList.vue';
import ServerPanel from './ServerPanel.vue';
import SessionDetail from './SessionDetail.vue';
import SessionTree from './SessionTree.vue';

// The Server activity tab (WP 5.10 plan §2.9; UI-15, board NebActivity): the page header (the connection, "Server
// activity", how many sessions and how many wait, in words, the Sessions / Locks / Server switch and Refresh), a quiet
// line of auto-refresh and, on Sessions, the filters and search, the lines that say what the list leaves out, then Sessions (the blocking chains and the
// selected session's details), Locks or Server. Its state lives in stores/activity.ts, so it survives the tab going
// off screen.

const props = defineProps<{ tab: TabOf<ServerActivityPayload> }>();
const shell = useShell();
/** Per tab, so two activity tabs on screen (WP 5.14) never share an id. */
const uid = useId();
const { t } = useI18n();
const activity = activityTab({
  ctx: shell,
  tabId: props.tab.id,
  connectionId: props.tab.connectionId ?? '',
  payload: props.tab.payload,
});
const detail = useTemplateRef<InstanceType<typeof SessionDetail>>('detail');
const tree = useTemplateRef<HTMLElement>('treeArea');

const VIEWS: ActivityView[] = ['sessions', 'locks', 'server'];
const FILTERS = ['hideIdle', 'hideBackground', 'hideOwn'] as const;
const interval = computed({
  get: () => String(activity.payload.value.refreshSeconds),
  set: (value: string) => activity.update({ refreshSeconds: Number(value) as RefreshSeconds }),
});
const payload = computed(() => activity.payload.value);
const connections = useConnectionsStore();
const connectionName = computed(() => connections.byId(activity.connectionId)?.name ?? '');
/** "12 sessions · 1 is waiting · refreshed every 5 seconds", amber while one waits. */
const status = computed(() => {
  const items = activity.sessions.value?.items;
  if (!items) return { tone: 'neutral' as const, text: t('serverActivity.header.loading') };
  const waiting = items.filter((p) => p.state === 'waiting').length;
  const parts = [t('serverActivity.header.sessions', { count: items.length }, items.length)];
  if (waiting > 0) parts.push(t('serverActivity.header.waiting', { count: waiting }, waiting));
  const seconds = payload.value.refreshSeconds;
  parts.push(
    seconds === 0 ? t('serverActivity.header.manual') : t('serverActivity.header.every', { seconds }),
  );
  return { tone: waiting > 0 ? ('warning' as const) : ('neutral' as const), text: parts.join(' · ') };
});
/** The sessions by state, as stat tiles (UI-27, board NebActivity). */
const STATS = [
  { state: 'active', tone: 'success', icon: Activity },
  { state: 'waiting', tone: 'warning', icon: Clock },
  { state: 'idleInTransaction', tone: 'neutral', icon: TriangleAlert },
] as const;
const stats = computed(() => {
  const items = activity.sessions.value?.items;
  return items
    ? STATS.map((stat) => ({ ...stat, count: items.filter((p) => p.state === stat.state).length }))
    : null;
});
const pool = computed(() => activity.status.value?.connections ?? null);
const features = computed(() => shell.context.get('connection.capabilities')?.features ?? []);
const readOnly = computed(() => shell.context.get('safety.level') === 'readOnly');
const mac = shell.platform.platform === 'darwin';

const filtered = computed(() =>
  filterSessions(activity.sessions.value?.items ?? [], {
    hideIdle: payload.value.hideIdle,
    hideBackground: payload.value.hideBackground,
    hideOwn: payload.value.hideOwn,
    search: activity.search.value,
  }),
);
const rows = computed(() =>
  sessionRows(filtered.value, { sort: activity.sort.value, collapsed: activity.collapsed.value }),
);
const blocking = computed(() => {
  const id = activity.selectedId.value;
  return id === null
    ? []
    : (activity.sessions.value?.items ?? []).filter((p) => p.blockedBy.includes(id)).map((p) => p.id);
});

/** Why an action can't run for a session, translated; null when it can. */
function why(action: RowAction, process: ServerProcess): string | null {
  const key = whyNot(action, process, { features: features.value, readOnly: readOnly.value });
  return key === null ? null : t(key);
}

async function onAction(action: RowAction, process: ServerProcess): Promise<void> {
  if (why(action, process) !== null) return;
  const connectionId = activity.connectionId;
  switch (action) {
    case 'copy':
      return copyQuery(shell, process);
    case 'open':
      return openInQueryTab(shell, connectionId, process);
    case 'explain':
      return explainProcess(shell, connectionId, process);
    case 'cancelQuery':
    case 'endSession': {
      const mode = action === 'cancelQuery' ? 'query' : 'connection';
      const outcome = await killSession(shell, { connectionId, process, mode });
      if (outcome !== 'cancelled') await activity.refresh();
      tree.value?.querySelector<HTMLElement>('[role="treegrid"]')?.focus();
    }
  }
}

function setFilter(filter: (typeof FILTERS)[number], value: boolean): void {
  const patch: Partial<ServerActivityPayload> = {};
  patch[filter] = value;
  activity.update(patch);
}

function onSort(column: SessionColumn): void {
  const current = activity.sort.value;
  activity.sort.value =
    current.column === column
      ? { column, direction: current.direction === 'asc' ? 'desc' : 'asc' }
      : { column, direction: column === 'duration' ? 'desc' : 'asc' };
}

function onToggle(id: string): void {
  const next = new Set(activity.collapsed.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  activity.collapsed.value = next;
}

function selectSession(id: string): void {
  activity.update({ view: 'sessions' });
  activity.selectedId.value = id;
}

function reveal(ref: ObjectRef): void {
  void shell.commands.execute('explorer.reveal', { ref: { ...ref } });
}

function backToTree(): void {
  tree.value?.querySelector<HTMLElement>('[role="treegrid"]')?.focus();
}

const errorTitle = computed(() => `serverActivity.error.${payload.value.view}`);

onMounted(() => {
  const view = payload.value.view;
  const loaded =
    (view === 'sessions' && activity.sessions.value) ||
    (view === 'locks' && activity.locks.value) ||
    (view === 'server' && activity.status.value);
  if (!loaded) void activity.refresh();
  else activity.poller.reschedule();
});
</script>

<template>
  <CommonTabs
    :model-value="payload.view"
    class="flex h-full min-h-0 flex-col"
    data-testid="serverActivity.tab"
    @update:model-value="(view) => activity.update({ view: view as ActivityView })"
  >
    <CommonPageHeader
      :menu-label="t('serverActivity.header.menu')"
      class="px-6 pt-5 pb-3"
      data-testid="serverActivity.header"
    >
      <template #lead>
        <CommonIconTile :size="44" applet="database"><Activity aria-hidden="true" /></CommonIconTile>
      </template>
      <template #breadcrumb>
        <span translate="no">{{ connectionName }}</span>
      </template>
      <template #title>{{ t('serverActivity.header.title') }}</template>
      <template #status>
        <CommonStatusLine :tone="status.tone" data-testid="serverActivity.header.status">{{
          status.text
        }}</CommonStatusLine>
      </template>
      <template #actions>
        <CommonTabsList variant="segmented" :aria-label="t('serverActivity.view.label')">
          <CommonTabsTrigger
            v-for="view in VIEWS"
            :key="view"
            :value="view"
            :data-testid="`serverActivity.view.${view}`"
          >
            {{ t(`serverActivity.view.${view}`) }}
          </CommonTabsTrigger>
        </CommonTabsList>
        <CommonButton
          variant="secondary"
          :disabled="activity.poller.loading.value"
          data-testid="serverActivity.toolbar.refresh"
          @click="activity.refresh()"
        >
          <RefreshCw
            class="size-3.5"
            :class="activity.poller.loading.value ? 'motion-safe:animate-spin' : ''"
            aria-hidden="true"
          />
          {{ t('serverActivity.toolbar.refresh') }}
        </CommonButton>
      </template>
    </CommonPageHeader>
    <div v-if="stats" class="grid shrink-0 grid-cols-2 gap-3 px-6 pb-3 md:grid-cols-4">
      <CommonStatTile
        v-for="stat in stats"
        :key="stat.state"
        :value="stat.count"
        :label="t(`serverActivity.stat.${stat.state}`)"
        :tone="stat.tone"
        :data-testid="`serverActivity.stat.${stat.state}`"
      >
        <template #icon><component :is="stat.icon" aria-hidden="true" /></template>
      </CommonStatTile>
      <CommonCard
        v-if="pool && pool.max !== null"
        class="flex-row items-center gap-3 px-4 py-4"
        data-testid="serverActivity.stat.connections"
      >
        <CommonProgressRing
          :value="pool.current"
          :max="pool.max"
          :size="44"
          applet="database"
          :label="t('serverActivity.stat.connectionsOf', { current: pool.current, max: pool.max })"
        />
        <span class="grid min-w-0">
          <span class="text-text truncate text-sm font-semibold">{{
            t('serverActivity.stat.connections')
          }}</span>
          <span class="text-text-2 truncate text-xs">{{
            t('serverActivity.stat.connectionsOf', { current: pool.current, max: pool.max })
          }}</span>
        </span>
      </CommonCard>
    </div>
    <div class="border-line-faint text-text-2 flex flex-wrap items-center gap-3 border-b px-6 pb-3 text-sm">
      <CommonLabel :for="`${uid}-interval`" class="text-text-2 text-sm font-normal">{{
        t('serverActivity.toolbar.interval')
      }}</CommonLabel>
      <CommonNativeSelect
        :id="`${uid}-interval`"
        v-model="interval"
        class="h-8 w-28"
        data-testid="serverActivity.toolbar.interval"
      >
        <CommonNativeSelectOption
          v-for="seconds in REFRESH_CHOICES"
          :key="seconds"
          :value="String(seconds)"
          >{{
            seconds === 0 ? t('serverActivity.toolbar.off') : t('serverActivity.toolbar.every', { seconds })
          }}</CommonNativeSelectOption
        >
      </CommonNativeSelect>
      <template v-if="payload.view === 'sessions'">
        <!-- UI-27 (board NebActivity): the filters are pills, ticked while on. -->
        <CommonToggle
          v-for="filter in FILTERS"
          :key="filter"
          variant="outline"
          :model-value="payload[filter]"
          class="h-7 rounded-full px-3 text-xs data-[state=on]:bg-primary data-[state=on]:text-primary-foreground"
          :data-testid="`serverActivity.toolbar.${filter}`"
          @update:model-value="(value: boolean) => setFilter(filter, value)"
        >
          <Check v-if="payload[filter]" aria-hidden="true" />
          {{ t(`serverActivity.toolbar.${filter}`) }}
        </CommonToggle>
        <CommonInput
          v-model="activity.search.value"
          class="ml-auto h-8 w-56"
          :placeholder="t('serverActivity.toolbar.search')"
          :aria-label="t('serverActivity.toolbar.search')"
          data-testid="serverActivity.toolbar.search"
        />
      </template>
    </div>

    <div v-if="activity.poller.error.value" class="grid gap-2 p-3">
      <ErrorBlock :error="activity.poller.error.value" :title="t(errorTitle)" />
      <div>
        <CommonButton size="sm" data-testid="serverActivity.error.retry" @click="activity.refresh()">{{
          t('serverActivity.error.retry')
        }}</CommonButton>
      </div>
    </div>

    <CommonTabsContent value="sessions" class="flex min-h-0 flex-1 flex-col">
      <p
        v-if="activity.status.value?.limitedBy"
        class="text-text-2 border-line border-b px-3 py-1.5 text-xs"
        role="note"
        data-testid="serverActivity.sessions.limited"
      >
        {{
          t('serverActivity.sessions.limited', {
            privilege: visibleControls(activity.status.value.limitedBy),
          })
        }}
      </p>
      <p
        v-if="activity.sessions.value?.truncated"
        class="text-text-2 border-line border-b px-3 py-1.5 text-xs"
        role="note"
        data-testid="serverActivity.sessions.truncated"
      >
        {{ t('serverActivity.sessions.truncated', { count: activity.sessions.value.items.length }) }}
      </p>
      <div class="flex min-h-0 flex-1">
        <div ref="treeArea" class="flex min-h-0 min-w-0 flex-1 flex-col">
          <EmptyState
            v-if="activity.sessions.value && activity.sessions.value.items.length === 0"
            :title="t('serverActivity.empty.none')"
            :action="{ label: t('serverActivity.toolbar.refresh'), commandId: 'serverActivity.refresh' }"
          />
          <EmptyState
            v-else-if="activity.sessions.value && rows.length === 0"
            :title="t('serverActivity.empty.filtered')"
          >
            <CommonButton
              v-if="payload.hideIdle"
              size="sm"
              data-testid="serverActivity.empty.action"
              @click="activity.update({ hideIdle: false })"
              >{{ t('serverActivity.empty.showIdle') }}</CommonButton
            >
            <CommonButton
              v-else-if="activity.search.value.trim() !== ''"
              size="sm"
              data-testid="serverActivity.empty.action"
              @click="activity.search.value = ''"
              >{{ t('serverActivity.empty.clearSearch') }}</CommonButton
            >
            <CommonButton
              v-else
              size="sm"
              data-testid="serverActivity.empty.action"
              @click="activity.update({ hideBackground: false, hideOwn: false })"
              >{{ t('serverActivity.empty.clearFilters') }}</CommonButton
            >
          </EmptyState>
          <SessionTree
            v-else-if="activity.sessions.value"
            :rows="rows"
            :selected-id="activity.selectedId.value"
            :sort="activity.sort.value"
            :why="why"
            :mac="mac"
            @select="(id) => (activity.selectedId.value = id)"
            @toggle="onToggle"
            @sort="onSort"
            @action="onAction"
            @details="detail?.focus()"
          />
        </div>
        <SessionDetail
          ref="detail"
          :process="activity.selected.value"
          :blocking="blocking"
          :why="why"
          @action="onAction"
          @select="selectSession"
          @back="backToTree"
        />
      </div>
    </CommonTabsContent>

    <CommonTabsContent value="locks" class="flex min-h-0 flex-1 flex-col">
      <LocksList
        v-if="activity.locks.value"
        :locks="activity.locks.value.items"
        :only-waiting="activity.onlyWaiting.value"
        :can-reveal="shell.commands.exists('explorer.reveal')"
        @update:only-waiting="(value) => (activity.onlyWaiting.value = value)"
        @session="selectSession"
        @reveal="reveal"
      />
    </CommonTabsContent>

    <CommonTabsContent value="server" class="flex min-h-0 flex-1 flex-col">
      <ServerPanel
        :status="activity.status.value"
        :variables="activity.variables.value"
        :variables-error="activity.variablesError.value"
        :kind="activity.variablesKind.value"
        :search="activity.variablesSearch.value"
        @kind="activity.setVariablesKind"
        @search="(text) => (activity.variablesSearch.value = text)"
      />
    </CommonTabsContent>
  </CommonTabs>
</template>
