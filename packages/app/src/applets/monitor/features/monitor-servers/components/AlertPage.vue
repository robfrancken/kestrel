<script setup lang="ts">
import { ChevronDown } from '@lucide/vue';
import type { MonitorAlert, MonitorServerDetail } from '@suite/contracts';
import {
  CommonBadge,
  CommonButton,
  CommonCard,
  CommonChip,
  CommonDropdownMenu,
  CommonDropdownMenuContent,
  CommonDropdownMenuItem,
  CommonDropdownMenuTrigger,
} from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import EnvironmentBadge from '#app/shared/components/EnvironmentBadge.vue';
import { useNow } from '#app/shell/components/home/age';
import { useSettingsStore } from '#app/shell/stores/settings';
import { useShell } from '#app/shell/use-shell';
import { ago, alertTab, lasted, severityTone } from '#app/applets/monitor/shared/look';
import { useMonitorServerStore } from '../stores/server';

// An alert's page (monitor applet design §4.11, §5.3; board PulsarAlert): its title and severity, how long it has been
// open, Snooze… and the button that shows what it is about; what the check found, in facts (never a log line); its
// history; and the rule that raised it, on or off for this server, with its reminder. Notifications link here.
const props = defineProps<{ server: MonitorServerDetail; alertId: string }>();
const { t } = useI18n();
const ctx = useShell();
const store = useMonitorServerStore();
const settings = useSettingsStore();
const now = useNow();
const tr = (key: string, params?: Record<string, unknown>, plural?: number): string =>
  ctx.i18n.t(key, params, plural);

const alert = computed(
  (): MonitorAlert | null => store.alerts.find((a) => a.alertId === props.alertId) ?? null,
);
const tab = computed(() => (alert.value ? alertTab(alert.value.ruleId) : 'health'));
const see = (): void =>
  void ctx.commands.execute('monitor.openServer', {
    payload: { serverId: props.server.serverId, tab: tab.value },
  });
const back = (): void =>
  void ctx.commands.execute('monitor.openServer', {
    payload: { serverId: props.server.serverId, tab: 'health' },
  });

const SNOOZES = { hour: 3_600_000, day: 86_400_000, week: 7 * 86_400_000 } as const;
async function snooze(choice: keyof typeof SNOOZES): Promise<void> {
  const until = new Date(Date.now() + SNOOZES[choice]).toISOString();
  await ctx.core.monitor.alerts.snooze({ alertId: props.alertId, until });
}

/** The rule's reminder, from the setting: kernel and security updates remind every N days. */
const reminderDays = computed(() => {
  const rules = settings.settings['monitor.rules'];
  const id = alert.value?.ruleId;
  return id === 'kernel'
    ? rules.kernel.reminderDays
    : id === 'securityUpdates'
      ? rules.securityUpdates.reminderDays
      : null;
});
const ruleOn = computed(() => {
  const id = alert.value?.ruleId;
  if (!id || id === 'hostKeyChanged') return true;
  return settings.settings['monitor.rules'][id].enabled;
});
const DATE = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
/** What the watcher already sent while {brand} was closed (MON-37): it isn't notified again. */
const TIME = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });
const updates = computed(() => store.updates);
</script>

<template>
  <p v-if="!alert" class="text-text-2 m-0 text-sm" data-testid="monitor.alert.missing">
    {{ t('monitor.alert.missing') }}
  </p>
  <div v-else class="flex flex-col gap-4" data-testid="monitor.alert.page">
    <div class="flex flex-wrap items-start justify-between gap-3">
      <div class="flex min-w-0 flex-col gap-1">
        <button
          type="button"
          class="text-text-2 hover:text-text self-start text-xs"
          data-testid="monitor.alert.back"
          @click="back"
        >
          {{ t('monitor.alert.back', { server: server.name }) }}
        </button>
        <h2 class="text-text m-0 flex flex-wrap items-center gap-2 text-lg font-semibold">
          {{ alert.title }}
          <CommonBadge :tone="severityTone(alert.severity)">{{
            t(`monitor.severity.${alert.severity}`)
          }}</CommonBadge>
          <CommonBadge v-if="alert.state !== 'firing'" tone="neutral">{{
            t(`monitor.alert.state.${alert.state}`)
          }}</CommonBadge>
          <CommonBadge v-if="alert.muted" tone="neutral">{{ t('monitor.state.muted') }}</CommonBadge>
        </h2>
        <p class="text-text-2 m-0 text-sm">
          {{
            t('monitor.alert.line', {
              server: server.name,
              open: lasted(alert.openedAt, now, tr),
              changed: ago(alert.changedAt, now, tr),
            })
          }}
        </p>
        <p
          v-if="alert.sentByWatcher"
          class="text-text-2 m-0 text-sm"
          data-testid="monitor.alert.sentByWatcher"
        >
          {{
            t('monitor.alert.sentByWatcher', {
              time: TIME.format(new Date(alert.sentByWatcher.at)),
              via: t(`monitor.alert.via.${alert.sentByWatcher.via}`),
            })
          }}
        </p>
      </div>
      <div class="flex items-center gap-2">
        <CommonDropdownMenu v-if="alert.state !== 'resolved'">
          <CommonDropdownMenuTrigger as-child>
            <CommonButton variant="secondary" data-testid="monitor.alert.snooze"
              >{{ t('monitor.alert.snooze') }}<ChevronDown aria-hidden="true"
            /></CommonButton>
          </CommonDropdownMenuTrigger>
          <CommonDropdownMenuContent align="end">
            <CommonDropdownMenuItem
              v-for="choice in ['hour', 'day', 'week'] as const"
              :key="choice"
              :data-testid="`monitor.alert.snooze.${choice}`"
              @select="snooze(choice)"
              >{{ t(`monitor.alert.snoozeFor.${choice}`) }}</CommonDropdownMenuItem
            >
          </CommonDropdownMenuContent>
        </CommonDropdownMenu>
        <CommonButton data-testid="monitor.alert.see" @click="see">{{
          t(`monitor.overview.see.${tab}`)
        }}</CommonButton>
      </div>
    </div>

    <CommonCard role="region" class="gap-0 p-5" :aria-label="t('monitor.alert.found')">
      <h3 class="text-text m-0 mb-3 text-sm font-semibold">{{ t('monitor.alert.found') }}</h3>
      <dl class="m-0 grid grid-cols-[auto_1fr] items-center gap-x-6 gap-y-2.5 text-sm">
        <dt class="text-text-2">{{ t('monitor.alert.server') }}</dt>
        <dd class="m-0 flex items-center gap-2">
          <span translate="no">{{ server.name }}</span
          ><EnvironmentBadge :environment="server.environment" />
        </dd>
        <template v-if="alert.ruleId === 'kernel' && updates">
          <dt class="text-text-2">{{ t('monitor.alert.runningKernel') }}</dt>
          <dd class="m-0">
            <CommonChip mono>{{ updates.kernel.running }}</CommonChip>
          </dd>
          <dt class="text-text-2">{{ t('monitor.alert.installedKernel') }}</dt>
          <dd class="m-0">
            <CommonChip mono>{{ updates.kernel.newestInstalled ?? '—' }}</CommonChip>
          </dd>
          <template v-if="updates.kernel.rebootPackages.length > 0">
            <dt class="text-text-2">{{ t('monitor.alert.askedBy') }}</dt>
            <dd class="m-0 flex flex-wrap gap-1.5">
              <CommonChip v-for="name in updates.kernel.rebootPackages" :key="name" mono>{{
                name
              }}</CommonChip>
            </dd>
          </template>
          <template v-if="updates.needsRestart.services.length > 0">
            <dt class="text-text-2">{{ t('monitor.alert.oldLibraries') }}</dt>
            <dd class="m-0">{{ updates.needsRestart.services.join(', ') }}</dd>
          </template>
        </template>
        <template v-else-if="alert.subject">
          <dt class="text-text-2">{{ t('monitor.alert.subject') }}</dt>
          <dd class="m-0" translate="no">{{ alert.subject }}</dd>
        </template>
      </dl>
      <p v-if="alert.body" class="text-text-2 m-0 mt-3 text-sm">{{ alert.body }}</p>
    </CommonCard>

    <CommonCard role="region" class="gap-0 p-5" :aria-label="t('monitor.alert.history')">
      <h3 class="text-text m-0 mb-3 text-sm font-semibold">{{ t('monitor.alert.history') }}</h3>
      <ol class="m-0 flex list-none flex-col gap-2 p-0 text-sm" data-testid="monitor.alert.history">
        <li v-if="alert.resolvedAt" class="flex justify-between gap-3">
          <span>{{ t('monitor.alert.resolved') }}</span
          ><span class="text-text-2">{{ DATE.format(new Date(alert.resolvedAt)) }}</span>
        </li>
        <li v-if="alert.snoozedUntil" class="flex justify-between gap-3">
          <span>{{ t('monitor.alert.snoozedUntil') }}</span
          ><span class="text-text-2">{{ DATE.format(new Date(alert.snoozedUntil)) }}</span>
        </li>
        <li v-if="alert.changedAt !== alert.openedAt" class="flex justify-between gap-3">
          <span>{{ t('monitor.alert.changed') }}</span
          ><span class="text-text-2">{{ DATE.format(new Date(alert.changedAt)) }}</span>
        </li>
        <li class="flex justify-between gap-3">
          <span>{{ t(alert.muted ? 'monitor.alert.openedMuted' : 'monitor.alert.opened') }}</span
          ><span class="text-text-2">{{ DATE.format(new Date(alert.openedAt)) }}</span>
        </li>
      </ol>
    </CommonCard>

    <CommonCard
      role="region"
      class="flex-row flex-wrap items-center justify-between gap-3 p-5"
      :aria-label="t('monitor.alert.rule')"
    >
      <div class="flex flex-col gap-0.5">
        <span class="text-text text-sm font-medium">{{ t(`monitor.rule.${alert.ruleId}`) }}</span>
        <span class="text-text-2 text-xs">{{
          reminderDays === null
            ? t(ruleOn ? 'monitor.alert.ruleOn' : 'monitor.alert.ruleOff', { server: server.name })
            : t('monitor.alert.ruleReminder', { server: server.name, count: reminderDays }, reminderDays)
        }}</span>
      </div>
      <CommonButton
        variant="ghost"
        size="sm"
        data-testid="monitor.alert.settings"
        @click="ctx.commands.execute('settings.open', { section: 'monitor-rules' })"
        >{{ t('monitor.overview.settings') }}</CommonButton
      >
    </CommonCard>
  </div>
</template>
