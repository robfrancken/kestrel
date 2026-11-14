<script setup lang="ts">
import { RefreshCw, Server as ServerIcon, Slash } from '@lucide/vue';
import { appletName } from '@suite/brand';
import { MONITOR_SERVER_TABS, type MonitorAlert, type MonitorServerTab } from '@suite/contracts';
import {
  CommonBadge,
  CommonButton,
  CommonDropdownMenuItem,
  CommonDropdownMenuSeparator,
  CommonIconTile,
  CommonLoadingRows,
  CommonNotice,
  CommonPageHeader,
  CommonTabs,
  CommonTabsContent,
  CommonTabsList,
  CommonTabsTrigger,
} from '@suite/ui-kit';
import { computed, onUnmounted, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import EmptyState from '#app/shared/components/EmptyState.vue';
import EnvironmentBadge from '#app/shared/components/EnvironmentBadge.vue';
import { useNow } from '#app/shell/components/home/age';
import type { TabOf } from '#app/shell/types';
import { useShell } from '#app/shell/use-shell';
import { ago, SEVERITY_ORDER } from '#app/applets/monitor/shared/look';
import type { ServerPagePayload } from '../feature';
import WatcherSheet from '#app/applets/monitor/shared/WatcherSheet.vue';
import { useMonitorServerStore } from '../stores/server';
import AlertPage from './AlertPage.vue';
import ErrorsTab from './ErrorsTab.vue';
import HealthTab from './HealthTab.vue';
import LoginDialog from './LoginDialog.vue';
import LogsTab from './LogsTab.vue';
import MuteDialog from './MuteDialog.vue';
import SecurityTab from './SecurityTab.vue';
import ServicesTab from './ServicesTab.vue';
import UnwatchDialog from './UnwatchDialog.vue';
import UpdatesTab from './UpdatesTab.vue';

// A watched server's page (monitor applet design §5.3; boards PulsarHealth to PulsarUpdates): the page's one icon
// tile (grey, or the status colour while it has a problem), the path back, the name and its environment, one line
// ("Ubuntu 24.04 · up 41 days · checked 20 s ago"), Check now and a ··· menu; at most one alert strip; then the tabs,
// with count pills. It moves by running monitor.* commands (the overview feature owns where the applet is).
const props = defineProps<{ tab: TabOf<ServerPagePayload> }>();
const { t } = useI18n();
const ctx = useShell();
const store = useMonitorServerStore();
const now = useNow();
const tr = (key: string, params?: Record<string, unknown>, plural?: number): string =>
  ctx.i18n.t(key, params, plural);

const payload = computed(() => props.tab.payload);
watch(
  () => payload.value.serverId,
  (id) => void store.open(id),
  { immediate: true },
);
onUnmounted(() => store.close());

const server = computed(() => (store.detail?.serverId === payload.value.serverId ? store.detail : null));
const TABS = MONITOR_SERVER_TABS;
/** The Security tab's pill: open critical and high findings, from the server's record when it carries them. */
const securityCount = (vulns: { critical: number; high: number } | null | undefined): number =>
  (vulns?.critical ?? 0) + (vulns?.high ?? 0);
const counts = computed((): Partial<Record<MonitorServerTab, number>> => ({
  services: store.services.filter((s) => s.watched && s.state === 'failed').length,
  errors: store.groups.filter((g) => g.status === 'open').length,
  updates: store.updates?.pending.filter((u) => u.security).length ?? 0,
  security: securityCount(server.value?.counts.vulns ?? store.vulnCounts),
}));

const go = (tab: MonitorServerTab): void =>
  void ctx.commands
    .execute('monitor.openServer', { payload: { serverId: payload.value.serverId, tab } })
    .catch(() => undefined);
const overview = (): void => void ctx.commands.execute('monitor.openOverview').catch(() => undefined);
const checking = shallowRef(false);
async function checkNow(): Promise<void> {
  checking.value = true;
  try {
    await ctx.core.monitor.servers.check({ serverId: payload.value.serverId });
  } finally {
    checking.value = false;
  }
}

/** "Ubuntu 24.04 · up 41 days · checked 20 s ago". */
const line = computed(() => {
  const s = server.value;
  if (!s) return '';
  const parts: string[] = [];
  if (s.os) parts.push(s.os.pretty.replace(/ LTS$/, '').replace(/\.\d+$/, ''));
  if (s.uptimeSeconds !== null) {
    const days = Math.floor(s.uptimeSeconds / 86_400);
    parts.push(t('monitor.server.up', { count: days }, days));
  }
  parts.push(
    s.lastCheckedAt === null
      ? t('monitor.server.firstCheck')
      : t('monitor.server.checked', { ago: ago(s.lastCheckedAt, now.value, tr) }),
  );
  return parts.join(' · ');
});

/** The one strip (§5.3): host key, sign-in, unreachable, then the most severe firing alert, then an access gap. */
const strip = computed(
  (): { tone: 'failed' | 'needsYou'; text: string; action: string; run: () => void } | null => {
    const s = server.value;
    if (!s) return null;
    if (s.state === 'hostKeyChanged')
      return {
        tone: 'failed',
        text: t('monitor.server.strip.hostKey', { server: s.name }),
        action: 'monitor.server.strip.reviewHostKey',
        run: () => void ctx.commands.execute('settings.open', { section: 'servers' }),
      };
    if (s.state === 'needsSignIn')
      return {
        tone: 'needsYou',
        text: t('monitor.server.strip.signIn', { server: s.name }),
        action: 'monitor.server.strip.signInAndCheck',
        run: () => void checkNow(),
      };
    if (s.state === 'unreachable')
      return {
        tone: 'failed',
        text: t('monitor.server.strip.unreachable', { server: s.name }),
        action: 'monitor.server.strip.tryAgain',
        run: () => void checkNow(),
      };
    const alert = [...store.alerts]
      .filter((a) => a.state === 'firing')
      .sort((a, b) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity))[0];
    if (alert) return alertStrip(alert, s.name);
    const gap = s.access.gaps[0];
    if (gap)
      return {
        tone: 'needsYou',
        text: t(
          `monitor.server.strip.gap.${gap.gap}`,
          { count: gap.affects.length, login: s.access.login },
          gap.affects.length,
        ),
        action: 'monitor.server.strip.howToFix',
        // needrestart's fix sits with what it reads, on Updates; every other gap's with its sources, on Logs.
        run: () => go(gap.gap === 'needrestartOld' ? 'updates' : 'logs'),
      };
    return null;
  },
);
function alertStrip(alert: MonitorAlert, name: string) {
  const tone = alert.severity === 'critical' ? ('failed' as const) : ('needsYou' as const);
  if (alert.ruleId === 'kernel')
    return {
      tone,
      text: t('monitor.server.strip.kernel', { server: name }),
      action: 'monitor.server.strip.seeUpdates',
      run: () => go('updates'),
    };
  if (alert.ruleId === 'securityUpdates')
    return { tone, text: alert.title, action: 'monitor.server.strip.seeUpdates', run: () => go('updates') };
  if (alert.ruleId === 'serviceDown')
    return {
      tone,
      text: `${alert.title}. ${alert.body}`,
      action: 'monitor.server.strip.seeServices',
      run: () => go('services'),
    };
  return {
    tone,
    text: alert.title,
    action: 'monitor.server.strip.openAlert',
    run: () => void ctx.commands.execute('monitor.openAlert', { payload: { alertId: alert.alertId } }),
  };
}

const muting = shallowRef(false);
const switching = shallowRef(false);
const unwatching = shallowRef(false);
/** The watcher and its alert channels (Phase 3, §4.10). */
const watching = shallowRef(false);
async function deleteData(): Promise<void> {
  const s = server.value;
  if (!s) return;
  const yes = await ctx.dialogs.confirm({
    title: t('monitor.server.deleteData.title', { server: s.name }),
    message: t('monitor.server.deleteData.message'),
    confirmLabel: t('monitor.server.deleteData.confirm'),
    destructive: true,
  });
  if (!yes) return;
  await ctx.core.monitor.servers.deleteData({ serverId: s.serverId });
  await store.refresh();
}
const openInDeploy = (): void =>
  void ctx.commands
    .execute('deploy.openServer', { payload: { serverId: payload.value.serverId } })
    .catch(() => undefined);
</script>

<template>
  <div class="@container min-h-0 flex-1 overflow-auto" data-testid="monitor.server">
    <div class="mx-auto flex max-w-[1000px] flex-col gap-4 px-6 pt-7 pb-12 @2xl:px-10">
      <EmptyState
        v-if="store.loadError && !server"
        :title="t('monitor.server.loadFailed')"
        :error="store.loadError"
        :retry="store.refresh"
        data-testid="monitor.server.loadFailed"
      />
      <CommonLoadingRows v-else-if="!server" :label="t('monitor.server.loading')" :rows="4" />
      <template v-else>
        <CommonPageHeader :menu-label="t('monitor.server.menu')" data-testid="monitor.server.header">
          <template #lead>
            <CommonIconTile
              :size="44"
              :tone="server.state === 'problem' || server.state === 'unreachable' ? 'danger' : undefined"
            >
              <ServerIcon aria-hidden="true" />
            </CommonIconTile>
          </template>
          <template #breadcrumb>
            <nav :aria-label="t('monitor.server.path')" class="flex items-center gap-1.5">
              <button
                type="button"
                class="hover:text-text"
                data-testid="monitor.server.back"
                @click="overview"
              >
                {{ appletName('monitor') }}
              </button>
              <Slash class="size-3" aria-hidden="true" />
              <span translate="no">{{ server.name }}</span>
            </nav>
          </template>
          <template #title>
            <span class="flex flex-wrap items-center gap-2.5">
              <span translate="no">{{ server.name }}</span>
              <EnvironmentBadge :environment="server.environment" />
              <CommonBadge v-if="server.mutedUntil" tone="neutral" data-testid="monitor.server.muted">{{
                t('monitor.state.muted')
              }}</CommonBadge>
            </span>
          </template>
          <template #status>
            <p class="text-text-2 m-0 text-sm" data-testid="monitor.server.line">{{ line }}</p>
          </template>
          <template #actions>
            <CommonButton
              :disabled="checking || server.state === 'checking'"
              data-testid="monitor.server.checkNow"
              @click="checkNow"
              ><RefreshCw
                aria-hidden="true"
                :class="{ 'animate-spin': checking || server.state === 'checking' }"
              />{{ t('monitor.server.checkNow') }}</CommonButton
            >
          </template>
          <template #menu>
            <CommonDropdownMenuItem data-testid="monitor.server.mute" @select="muting = true">{{
              t(server.mutedUntil ? 'monitor.server.unmuteMenu' : 'monitor.server.muteMenu')
            }}</CommonDropdownMenuItem>
            <CommonDropdownMenuItem data-testid="monitor.server.switchLogin" @select="switching = true">{{
              t('monitor.server.switchLogin')
            }}</CommonDropdownMenuItem>
            <CommonDropdownMenuItem data-testid="monitor.server.watcher" @select="watching = true">{{
              t('monitor.server.watcherMenu')
            }}</CommonDropdownMenuItem>
            <CommonDropdownMenuItem data-testid="monitor.server.openInDeploy" @select="openInDeploy">{{
              t('monitor.server.openInDeploy')
            }}</CommonDropdownMenuItem>
            <CommonDropdownMenuSeparator />
            <CommonDropdownMenuItem data-testid="monitor.server.unwatch" @select="unwatching = true">{{
              t('monitor.server.unwatch.menu')
            }}</CommonDropdownMenuItem>
            <CommonDropdownMenuItem
              class="text-danger"
              data-testid="monitor.server.deleteData"
              @select="deleteData"
              >{{ t('monitor.server.deleteData.menu') }}</CommonDropdownMenuItem
            >
          </template>
        </CommonPageHeader>

        <CommonNotice v-if="strip" :tone="strip.tone" data-testid="monitor.server.notice">
          {{ strip.text }}
          <template #action>
            <CommonButton
              variant="secondary"
              size="sm"
              data-testid="monitor.server.notice.action"
              @click="strip.run()"
              >{{ t(strip.action) }}</CommonButton
            >
          </template>
        </CommonNotice>

        <AlertPage v-if="payload.alertId" :server="server" :alert-id="payload.alertId" />
        <CommonTabs
          v-else
          :model-value="payload.tab"
          class="flex flex-col gap-4"
          @update:model-value="(tab) => go(tab as MonitorServerTab)"
        >
          <CommonTabsList variant="segmented" :aria-label="t('monitor.server.tabs.label')">
            <CommonTabsTrigger
              v-for="each in TABS"
              :key="each"
              :value="each"
              :data-testid="`monitor.server.tabs.${each}`"
              >{{ t(`monitor.server.tabs.${each}`)
              }}<CommonBadge
                v-if="counts[each]"
                tone="neutral"
                :dot="false"
                class="ml-1.5 h-[18px] px-1.5"
                :data-testid="`monitor.server.tabs.${each}.count`"
                >{{ counts[each] }}</CommonBadge
              ></CommonTabsTrigger
            >
          </CommonTabsList>
          <CommonTabsContent value="health"><HealthTab :server="server" /></CommonTabsContent>
          <CommonTabsContent value="services"><ServicesTab :server="server" /></CommonTabsContent>
          <CommonTabsContent value="logs"><LogsTab :server="server" /></CommonTabsContent>
          <CommonTabsContent value="errors"
            ><ErrorsTab :server="server" :group-id="payload.groupId"
          /></CommonTabsContent>
          <CommonTabsContent value="updates"><UpdatesTab :server="server" /></CommonTabsContent>
          <CommonTabsContent value="security"><SecurityTab :server="server" /></CommonTabsContent>
        </CommonTabs>
      </template>
    </div>
    <MuteDialog v-if="server" v-model:open="muting" :server="server" @changed="store.refresh()" />
    <UnwatchDialog v-if="server" v-model:open="unwatching" :server="server" @stopped="overview()" />
    <WatcherSheet
      v-if="server"
      v-model:open="watching"
      :server-id="server.serverId"
      :server-name="server.name"
    />
    <LoginDialog v-if="server" v-model:open="switching" :server="server" @changed="store.refresh()" />
  </div>
</template>
