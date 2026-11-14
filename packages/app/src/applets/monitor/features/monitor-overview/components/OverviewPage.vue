<script setup lang="ts">
import { Activity, ChevronRight, Plus } from '@lucide/vue';
import { appletName } from '@suite/brand';
import type { EnvironmentTag, MonitorAlert, MonitorServerTab, MonitoredServer } from '@suite/contracts';
import {
  CommonBadge,
  CommonButton,
  CommonCard,
  CommonChip,
  CommonDropdownMenuItem,
  CommonEmptyState,
  CommonListCard,
  CommonListRow,
  CommonLoadingRows,
  CommonNotice,
  CommonPageHeader,
  CommonSparkline,
  CommonStatTile,
} from '@suite/ui-kit';
import { computed, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import EmptyState from '#app/shared/components/EmptyState.vue';
import EnvironmentBadge from '#app/shared/components/EnvironmentBadge.vue';
import { useNow } from '#app/shell/components/home/age';
import { useShell } from '#app/shell/use-shell';
import {
  alertTab,
  count,
  daysSince,
  decimal,
  lasted,
  percent,
  severityTone,
  SEVERITY_ORDER,
  stateLook,
} from '#app/applets/monitor/shared/look';
import { useMonitorServersStore } from '../stores/servers';
import { useMonitorUiStore } from '../stores/ui';

// The overview (monitor applet design §5.2; board PulsarOverview): the title with one line of status, Watch a server
// and a ··· menu; at most one alert strip, the most severe firing alert; four stat tiles (a number, a short label and a
// badge or sparkline, no icon tile); the watched servers grouped by environment, each row's badge saying its state;
// and Needs you, the firing alerts newest first, at most five. Each empty state has one sentence, one action and the
// one big tile (§5.5).
const { t } = useI18n();
const ctx = useShell();
const store = useMonitorServersStore();
const ui = useMonitorUiStore();
const now = useNow();
const name = appletName('monitor');

const servers = computed(() => store.watched);
const needYou = computed(
  () => servers.value.filter((s) => s.state !== 'ok' && s.state !== 'checking').length,
);

/** The most severe firing alert, newest first among equals. */
const strip = computed((): MonitorAlert | null => {
  const sorted = [...store.firing].sort(
    (a, b) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity),
  );
  return sorted[0] ?? null;
});
const stripTab = computed(() => (strip.value ? alertTab(strip.value.ruleId) : 'health'));
const TIME = new Intl.DateTimeFormat(undefined, { timeStyle: 'short' });

const criticals = computed(() => store.firing.filter((a) => a.severity === 'critical').length);
const security = computed(() => servers.value.reduce((sum, s) => sum + s.counts.securityUpdates, 0));
const errorsToday = computed(() => servers.value.reduce((sum, s) => sum + s.counts.errors24h, 0));
/** The servers' states, as the Watched servers tile's bar: healthy, needing you, a problem. */
const spread = computed(() => ({
  ok: servers.value.filter((s) => s.state === 'ok').length,
  attention: servers.value.filter((s) => s.state === 'attention' || s.state === 'needsSignIn').length,
  problem: servers.value.filter((s) => ['problem', 'unreachable', 'hostKeyChanged'].includes(s.state)).length,
}));

const ENVIRONMENTS: readonly EnvironmentTag[] = ['production', 'staging', 'development', 'local'];
const groups = computed(() =>
  ENVIRONMENTS.map((environment) => ({
    environment,
    servers: servers.value.filter((s) => s.environment === environment),
  })).filter((group) => group.servers.length > 0),
);

const NEEDS_YOU_SHOWN = 5;
const showAll = shallowRef(false);
const needsYou = computed(() => (showAll.value ? store.firing : store.firing.slice(0, NEEDS_YOU_SHOWN)));

const nameOf = (serverId: string): string => store.serverOf(serverId)?.name ?? '';
const updatesLine = (server: MonitoredServer): string =>
  server.counts.securityUpdates > 0
    ? t('monitor.overview.security', { count: server.counts.securityUpdates }, server.counts.securityUpdates)
    : server.state === 'checking'
      ? '—'
      : t('monitor.overview.upToDate');

const open = (serverId: string, tab: MonitorServerTab = 'health'): void => ui.openServer(serverId, tab);
const openSettings = (section: string): void =>
  void ctx.commands.execute('settings.open', { section }).catch(() => undefined);
const checkAll = (): void => void ctx.commands.execute('monitor.checkNow').catch(() => undefined);
const dependencies = (): void =>
  void ctx.commands
    .execute('monitor.openDependencies', { projectId: store.projectId ?? undefined, payload: {} })
    .catch(() => undefined);
const linkServer = (): void =>
  void ctx.commands.execute('projects.showOverview', { projectId: store.projectId }).catch(() => undefined);
const watch = async (serverId: string): Promise<void> => {
  await ctx.core.monitor.servers.watch({ serverId });
  await store.load();
};

/** Which empty state shows, if any (§5.5). */
const empty = computed((): 'noServers' | 'noneWatched' | 'noLinked' | null => {
  if (!store.loaded || servers.value.length > 0) return null;
  if (store.projectId !== null && (store.list?.watched.length ?? 0) > 0) return 'noLinked';
  return store.available.length === 0 ? 'noServers' : 'noneWatched';
});
</script>

<template>
  <div class="@container min-h-0 flex-1 overflow-auto" data-testid="monitor.overview">
    <div class="mx-auto flex max-w-[1000px] flex-col gap-4 px-6 pt-7 pb-12 @2xl:px-10">
      <CommonPageHeader
        :title="name"
        :menu-label="t('monitor.overview.menu')"
        data-testid="monitor.overview.header"
      >
        <template #status>
          <p v-if="servers.length > 0" class="text-text-2 m-0 text-sm" data-testid="monitor.overview.status">
            {{
              needYou > 0
                ? t('monitor.overview.statusLine', {
                    watched: t('monitor.overview.watched', { count: servers.length }, servers.length),
                    needYou: t('monitor.overview.needYou', { count: needYou }, needYou),
                  })
                : t('monitor.overview.watched', { count: servers.length }, servers.length)
            }}
          </p>
        </template>
        <template #actions>
          <CommonButton data-testid="monitor.overview.watch" @click="ui.watching = true"
            ><Plus aria-hidden="true" />{{ t('monitor.overview.watchServer') }}</CommonButton
          >
        </template>
        <template #menu>
          <CommonDropdownMenuItem data-testid="monitor.overview.checkAll" @select="checkAll">{{
            t('monitor.overview.checkAll')
          }}</CommonDropdownMenuItem>
          <CommonDropdownMenuItem
            v-if="store.projectId"
            data-testid="monitor.overview.dependencies"
            @select="dependencies"
            >{{ t('monitor.overview.dependencies') }}</CommonDropdownMenuItem
          >
          <CommonDropdownMenuItem data-testid="monitor.overview.settings" @select="openSettings('monitor')">{{
            t('monitor.overview.settings')
          }}</CommonDropdownMenuItem>
        </template>
      </CommonPageHeader>

      <EmptyState
        v-if="store.loadError"
        :title="t('monitor.overview.loadFailed')"
        :error="store.loadError"
        :retry="store.load"
        data-testid="monitor.overview.loadFailed"
      />
      <CommonLoadingRows v-else-if="!store.loaded" :label="t('monitor.overview.loading')" :rows="4" />

      <template v-else-if="empty">
        <CommonEmptyState
          :title="t(`monitor.empty.${empty}.title`)"
          :eyebrow="name"
          :data-testid="`monitor.empty.${empty}`"
        >
          <template #icon><Activity aria-hidden="true" /></template>
          <p v-if="empty === 'noLinked'" class="text-text-2 m-0 text-sm">
            {{ t('monitor.empty.noLinked.text') }}
          </p>
          <p v-else class="text-text-2 m-0 text-sm">{{ t('monitor.empty.installsNothing') }}</p>
          <template #actions>
            <CommonButton
              v-if="empty === 'noLinked'"
              data-testid="monitor.empty.noLinked.action"
              @click="linkServer"
              >{{ t('monitor.empty.noLinked.action') }}</CommonButton
            >
            <CommonButton
              v-else-if="empty === 'noServers'"
              data-testid="monitor.empty.noServers.action"
              @click="openSettings('servers')"
              >{{ t('monitor.empty.addServer') }}</CommonButton
            >
          </template>
        </CommonEmptyState>
        <CommonListCard
          v-if="empty === 'noneWatched'"
          :title="t('monitor.empty.noneWatched.list')"
          :count="store.available.length"
          data-testid="monitor.empty.noneWatched.servers"
        >
          <ul role="list" class="m-0 flex list-none flex-col p-0">
            <li v-for="server in store.available" :key="server.serverId">
              <CommonListRow :title="server.name">
                <template #meta>
                  <CommonChip mono>{{ server.host }}</CommonChip>
                </template>
                <template #trailing>
                  <CommonButton
                    variant="secondary"
                    size="sm"
                    :data-testid="`monitor.empty.noneWatched.watch.${server.serverId}`"
                    @click="watch(server.serverId)"
                    >{{ t('monitor.overview.watch') }}</CommonButton
                  >
                </template>
              </CommonListRow>
            </li>
          </ul>
          <template #action>
            <CommonButton
              variant="ghost"
              size="sm"
              data-testid="monitor.empty.noneWatched.action"
              @click="openSettings('servers')"
              >{{ t('monitor.empty.addServer') }}</CommonButton
            >
          </template>
        </CommonListCard>
      </template>

      <template v-else>
        <CommonNotice
          v-if="strip"
          :tone="strip.severity === 'critical' ? 'failed' : 'needsYou'"
          data-testid="monitor.overview.notice"
        >
          {{
            strip.ruleId === 'serviceDown'
              ? t('monitor.overview.stripSince', {
                  server: nameOf(strip.serverId),
                  title: strip.title,
                  time: TIME.format(new Date(strip.openedAt)),
                })
              : t('monitor.overview.strip', { server: nameOf(strip.serverId), title: strip.title })
          }}
          <template #action>
            <CommonButton
              variant="secondary"
              size="sm"
              data-testid="monitor.overview.notice.action"
              @click="open(strip.serverId, stripTab)"
              >{{ t(`monitor.overview.see.${stripTab}`) }}</CommonButton
            >
          </template>
        </CommonNotice>

        <div class="grid grid-cols-2 gap-3 @3xl:grid-cols-4">
          <CommonStatTile
            :value="servers.length"
            :label="t('monitor.overview.tile.servers')"
            data-testid="monitor.overview.tile.servers"
          >
            <span class="flex h-[6px] w-[72px] gap-[3px]" aria-hidden="true">
              <span v-if="spread.ok" class="bg-success rounded-full" :style="{ flex: spread.ok }" />
              <span
                v-if="spread.attention"
                class="bg-warning rounded-full"
                :style="{ flex: spread.attention }"
              />
              <span v-if="spread.problem" class="bg-danger rounded-full" :style="{ flex: spread.problem }" />
            </span>
          </CommonStatTile>
          <CommonStatTile
            :value="store.firing.length"
            :label="t('monitor.overview.tile.alerts')"
            data-testid="monitor.overview.tile.alerts"
          >
            <CommonBadge v-if="criticals > 0" tone="danger">{{
              t('monitor.overview.critical', { count: criticals }, criticals)
            }}</CommonBadge>
          </CommonStatTile>
          <CommonStatTile
            :value="security"
            :label="t('monitor.overview.tile.updates')"
            data-testid="monitor.overview.tile.updates"
          >
            <CommonChip v-if="store.oldestSecurity">{{
              t(
                'monitor.overview.oldest',
                { count: daysSince(store.oldestSecurity, now) },
                daysSince(store.oldestSecurity, now),
              )
            }}</CommonChip>
          </CommonStatTile>
          <CommonStatTile
            :value="count(errorsToday)"
            :label="t('monitor.overview.tile.errors')"
            data-testid="monitor.overview.tile.errors"
          >
            <CommonSparkline v-if="store.errorsHourly.length > 1" :values="store.errorsHourly" :width="72" />
          </CommonStatTile>
        </div>

        <CommonCard
          v-for="group in groups"
          :key="group.environment"
          role="region"
          class="gap-0 px-2 py-2"
          :aria-label="t(`monitor.environment.${group.environment}`)"
          :data-testid="`monitor.overview.group.${group.environment}`"
        >
          <div
            class="text-text-3 grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 px-3 pt-1.5 pb-1 text-xs @3xl:grid-cols-[minmax(0,1fr)_120px_64px_56px_52px_48px_120px_116px_16px]"
          >
            <span class="flex items-center gap-2">
              <EnvironmentBadge :environment="group.environment" />
              <span>{{ group.servers.length }}</span>
            </span>
            <span class="hidden @3xl:block">{{ t('monitor.overview.column.cpu') }}</span>
            <span class="hidden @3xl:block">{{ t('monitor.overview.column.memory') }}</span>
            <span class="hidden @3xl:block">{{ t('monitor.overview.column.disk') }}</span>
            <span class="hidden @3xl:block">{{ t('monitor.overview.column.load') }}</span>
            <span class="hidden @3xl:block">{{ t('monitor.overview.column.alerts') }}</span>
            <span class="hidden @3xl:block">{{ t('monitor.overview.column.updates') }}</span>
            <span class="hidden @3xl:block">{{ t('monitor.overview.column.state') }}</span>
            <span class="hidden @3xl:block" />
          </div>
          <ul role="list" class="m-0 flex list-none flex-col p-0">
            <li
              v-for="server in group.servers"
              :key="server.serverId"
              class="border-line-faint border-t first:border-t-0"
            >
              <button
                type="button"
                class="hover:bg-accent-soft focus-visible:ring-ring/50 grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-3 rounded-[10px] px-3 py-2.5 text-left text-sm outline-none focus-visible:ring-3 @3xl:grid-cols-[minmax(0,1fr)_120px_64px_56px_52px_48px_120px_116px_16px]"
                :data-testid="`monitor.overview.server.${server.serverId}`"
                @click="open(server.serverId)"
              >
                <span class="flex min-w-0 flex-col gap-1">
                  <span class="text-text truncate font-medium" translate="no">{{ server.name }}</span>
                  <span class="flex flex-wrap gap-1.5">
                    <CommonChip mono translate="no">{{ server.host }}</CommonChip>
                    <CommonChip v-if="server.os">{{
                      server.os.pretty.replace(/ LTS$/, '').replace(/\.\d+$/, '')
                    }}</CommonChip>
                  </span>
                </span>
                <span class="hidden items-center gap-2 tabular-nums @3xl:flex">
                  {{ percent(server.latest.cpuPct) }}
                  <CommonSparkline
                    v-if="(store.trends.get(server.serverId)?.length ?? 0) > 1"
                    :values="store.trends.get(server.serverId)!"
                    :width="52"
                  />
                </span>
                <span class="hidden tabular-nums @3xl:block">{{ percent(server.latest.memPct) }}</span>
                <span class="hidden tabular-nums @3xl:block">{{ percent(server.latest.diskPctMax) }}</span>
                <span class="hidden tabular-nums @3xl:block">{{ decimal(server.latest.load1) }}</span>
                <span class="hidden tabular-nums @3xl:block">{{ server.counts.alerts || '—' }}</span>
                <span class="hidden flex-col @3xl:flex">
                  <span class="text-text-2">{{ updatesLine(server) }}</span>
                  <span v-if="server.counts.rebootRequired" class="text-warning text-xs">{{
                    t('monitor.overview.reboot')
                  }}</span>
                </span>
                <span class="flex justify-end @3xl:justify-start">
                  <CommonBadge
                    :tone="stateLook(server).tone"
                    :data-state="server.state"
                    :data-testid="`monitor.overview.server.${server.serverId}.state`"
                    >{{ t(`monitor.state.${stateLook(server).key}`) }}</CommonBadge
                  >
                </span>
                <ChevronRight class="text-text-3 hidden size-4 @3xl:block" aria-hidden="true" />
              </button>
            </li>
          </ul>
        </CommonCard>

        <CommonListCard
          v-if="store.firing.length > 0"
          :title="t('monitor.overview.needsYou')"
          :count="store.firing.length"
          data-testid="monitor.overview.alerts"
        >
          <template v-if="store.firing.length > NEEDS_YOU_SHOWN" #action>
            <CommonButton
              variant="ghost"
              size="sm"
              data-testid="monitor.overview.alerts.all"
              @click="showAll = !showAll"
              >{{ t(showAll ? 'monitor.overview.showFewer' : 'monitor.overview.showAll') }}</CommonButton
            >
          </template>
          <ul role="list" class="m-0 flex list-none flex-col p-0">
            <li v-for="alert in needsYou" :key="alert.alertId">
              <CommonListRow
                interactive
                :data-testid="`monitor.overview.alert.${alert.alertId}`"
                @click="ui.openAlert(alert.serverId, alert.alertId)"
              >
                <template #title>
                  {{ t('monitor.overview.alertRow', { server: nameOf(alert.serverId), title: alert.title }) }}
                </template>
                <template #trailing>
                  <span class="text-text-3 text-xs whitespace-nowrap">{{
                    alert.ruleId === 'serviceDown'
                      ? t('monitor.overview.since', { time: TIME.format(new Date(alert.openedAt)) })
                      : lasted(alert.openedAt, now, t)
                  }}</span>
                  <CommonBadge :tone="severityTone(alert.severity)">{{
                    t(`monitor.severity.${alert.severity}`)
                  }}</CommonBadge>
                </template>
              </CommonListRow>
            </li>
          </ul>
        </CommonListCard>
      </template>
    </div>
  </div>
</template>
