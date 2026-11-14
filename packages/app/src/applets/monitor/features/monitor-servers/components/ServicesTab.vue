<script setup lang="ts">
import { ChevronRight } from '@lucide/vue';
import { MONITOR_UNIT_PATTERN, type MonitorServerDetail, type MonitorService } from '@suite/contracts';
import {
  CommonBadge,
  CommonButton,
  CommonChip,
  CommonListCard,
  CommonSheet,
  CommonSheetContent,
  CommonSheetDescription,
  CommonSheetFooter,
  CommonSheetHeader,
  CommonSheetTitle,
  type CommonStatusTone,
} from '@suite/ui-kit';
import { computed, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { useNow } from '#app/shell/components/home/age';
import { useShell } from '#app/shell/use-shell';
import { ago, bytes } from '#app/applets/monitor/shared/look';
import PlanDialog from '#app/applets/monitor/shared/PlanDialog.vue';
import { unitOf, useUpkeep } from '../composables/upkeep';
import { useMonitorServerStore } from '../stores/server';

// A server's Services tab (monitor applet design §5.3, MON-6; board PulsarServices): one list card per group (Web,
// Data, Workers, Containers), each row with its name, chips for the unit and its restarts, a status badge, and its
// memory and "since" on the right. Timers and the other quiet units fold into one line. A row opens a sheet with its
// details and Show logs; Pin a unit… keeps one watched and listed.
const props = defineProps<{ server: MonitorServerDetail }>();
const { t } = useI18n();
const ctx = useShell();
const store = useMonitorServerStore();
const now = useNow();
const tr = (key: string, params?: Record<string, unknown>, plural?: number): string =>
  ctx.i18n.t(key, params, plural);

type Group = 'web' | 'data' | 'workers' | 'containers' | 'other';
const WEB = /^(nginx|apache2|httpd|caddy|php[\d.]*-fpm|frankenphp)$/;
const DATA = /^(mysql|mariadb|postgresql.*|redis.*|memcached|mongod)$/;
function groupOf(service: MonitorService): Group {
  if (service.kind === 'supervisor') return 'workers';
  if (service.kind === 'docker') return 'containers';
  if (service.kind === 'timer') return 'other';
  if (WEB.test(service.name)) return 'web';
  if (DATA.test(service.name)) return 'data';
  return 'other';
}
const ORDER: readonly Group[] = ['web', 'data', 'workers', 'containers'];
const showAll = shallowRef(false);
/** A service shows in its group when it is one of the known kinds, is pinned, or isn't running. */
const shown = (service: MonitorService): boolean =>
  showAll.value || groupOf(service) !== 'other' || service.pinned || service.state !== 'running';
const groups = computed(() => {
  const list = ORDER.map((group) => ({
    group,
    services: store.services.filter((s) => groupOf(s) === group),
  }));
  const others = store.services.filter((s) => groupOf(s) === 'other');
  return [...list, { group: 'other' as const, services: others.filter(shown) }].filter(
    (g) => g.services.length > 0,
  );
});
const folded = computed(() => store.services.filter((s) => !shown(s)).length);

const STATES: Record<MonitorService['state'], CommonStatusTone> = {
  running: 'success',
  stopped: 'neutral',
  failed: 'danger',
  restarting: 'warning',
  unknown: 'neutral',
};
const kindChip = (service: MonitorService): string =>
  service.kind === 'supervisor'
    ? t('monitor.services.supervisor')
    : service.kind === 'docker'
      ? t('monitor.services.docker')
      : service.id;
const TIME = new Intl.DateTimeFormat(undefined, { timeStyle: 'short' });
/** "since": a time today, else how long it has run. */
function since(service: MonitorService): string {
  if (service.since === null) return '—';
  const at = new Date(service.since);
  return now.value.getTime() - at.getTime() < 86_400_000 && at.getDate() === now.value.getDate()
    ? TIME.format(at)
    : ago(service.since, now.value, tr);
}

const open = shallowRef<MonitorService | null>(null);
function showLogs(service: MonitorService): void {
  store.logSources = service.logSourceIds.length > 0 ? [...service.logSourceIds] : null;
  open.value = null;
  void ctx.commands.execute('monitor.openServer', {
    payload: { serverId: props.server.serverId, tab: 'logs' },
  });
}

async function pin(): Promise<void> {
  const unit = await ctx.dialogs.prompt({
    title: t('monitor.services.pinTitle'),
    label: t('monitor.services.pinLabel'),
    confirmLabel: t('monitor.services.pinConfirm'),
  });
  if (unit === null) return;
  if (!MONITOR_UNIT_PATTERN.test(unit.trim())) {
    ctx.toasts.show({ kind: 'warning', title: t('monitor.services.pinInvalid', { unit }) });
    return;
  }
  await ctx.core.monitor.services.pin({ serverId: props.server.serverId, unit: unit.trim(), pinned: true });
  await store.refresh();
}
async function unpin(service: MonitorService): Promise<void> {
  await ctx.core.monitor.services.pin({ serverId: props.server.serverId, unit: service.id, pinned: false });
  open.value = null;
  await store.refresh();
}

// Restart… (§4.9, MON-34): a systemd service needrestart lists as running an old library, as a plan behind the confirm
// gate; the core refuses any other (`unitNotRestartable`), so only those offer it.
const upkeep = useUpkeep(() => props.server.serverId);
const { planOpen, make, apply, onStarted } = upkeep;
function restartable(service: MonitorService): boolean {
  const listed = store.updates?.needsRestart.services ?? [];
  return service.kind === 'systemd' && listed.some((name) => unitOf(name) === unitOf(service.id));
}
function restart(service: MonitorService): void {
  open.value = null;
  upkeep.open({ area: 'restart', units: [unitOf(service.id)] });
}
</script>

<template>
  <div class="flex flex-col gap-4" data-testid="monitor.services">
    <p v-if="store.services.length === 0" class="text-text-2 m-0 text-sm" data-testid="monitor.services.none">
      {{ t('monitor.services.none') }}
    </p>
    <CommonListCard
      v-for="(entry, index) in groups"
      :key="entry.group"
      :title="t(`monitor.services.group.${entry.group}`)"
      :count="entry.services.length"
      :data-testid="`monitor.services.group.${entry.group}`"
    >
      <template v-if="index === 0" #action>
        <CommonButton variant="ghost" size="sm" data-testid="monitor.services.pin" @click="pin">{{
          t('monitor.services.pinUnit')
        }}</CommonButton>
      </template>
      <ul role="list" class="m-0 flex list-none flex-col p-0">
        <li
          v-for="service in entry.services"
          :key="service.id"
          class="border-line-faint border-t first:border-t-0"
        >
          <button
            type="button"
            class="hover:bg-accent-soft focus-visible:ring-ring/50 grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-3 rounded-[10px] px-3 py-2.5 text-left text-sm outline-none focus-visible:ring-3 @2xl:grid-cols-[minmax(0,1fr)_80px_90px_100px_16px]"
            :data-testid="`monitor.services.row.${service.id}`"
            @click="open = service"
          >
            <span class="flex min-w-0 flex-col gap-1">
              <span class="text-text truncate font-medium" translate="no">{{ service.name }}</span>
              <span class="flex flex-wrap gap-1.5">
                <CommonChip
                  :mono="service.kind !== 'supervisor' && service.kind !== 'docker'"
                  translate="no"
                  >{{ kindChip(service) }}</CommonChip
                >
                <CommonChip v-if="(service.restarts ?? 0) > 0">{{
                  t('monitor.services.restarted', { count: service.restarts }, service.restarts ?? 0)
                }}</CommonChip>
                <CommonChip v-if="service.pinned">{{ t('monitor.services.pinned') }}</CommonChip>
              </span>
            </span>
            <span class="text-text-2 hidden text-right tabular-nums @2xl:block">{{
              service.memoryBytes === null ? t('monitor.services.unknown') : bytes(service.memoryBytes)
            }}</span>
            <span class="text-text-2 hidden text-right tabular-nums @2xl:block">{{ since(service) }}</span>
            <span class="flex justify-end">
              <CommonBadge :tone="STATES[service.state]">{{
                t(`monitor.services.state.${service.state}`)
              }}</CommonBadge>
            </span>
            <ChevronRight class="text-text-3 hidden size-4 @2xl:block" aria-hidden="true" />
          </button>
        </li>
      </ul>
    </CommonListCard>
    <p v-if="folded > 0 || showAll" class="text-text-2 m-0 flex items-center gap-2 px-1 text-sm">
      <span v-if="!showAll">{{ t('monitor.services.folded', { count: folded }, folded) }}</span>
      <CommonButton
        variant="ghost"
        size="sm"
        data-testid="monitor.services.showAll"
        @click="showAll = !showAll"
        >{{ t(showAll ? 'monitor.services.showFewer' : 'monitor.services.showAll') }}</CommonButton
      >
    </p>

    <CommonSheet :open="open !== null" @update:open="(value: boolean) => !value && (open = null)">
      <CommonSheetContent v-if="open" side="right" class="sm:max-w-md" data-testid="monitor.services.sheet">
        <CommonSheetHeader>
          <CommonSheetTitle translate="no">{{ open.name }}</CommonSheetTitle>
          <CommonSheetDescription>{{ t(`monitor.services.kind.${open.kind}`) }}</CommonSheetDescription>
        </CommonSheetHeader>
        <dl class="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 px-4 text-sm">
          <dt class="text-text-2">{{ t('monitor.services.detail.state') }}</dt>
          <dd class="m-0">
            <CommonBadge :tone="STATES[open.state]">{{
              t(`monitor.services.state.${open.state}`)
            }}</CommonBadge>
          </dd>
          <dt class="text-text-2">{{ t('monitor.services.detail.unit') }}</dt>
          <dd class="m-0 font-mono" translate="no">{{ open.id }}</dd>
          <dt class="text-text-2">{{ t('monitor.services.detail.since') }}</dt>
          <dd class="m-0">{{ since(open) }}</dd>
          <template v-if="open.restarts !== null">
            <dt class="text-text-2">{{ t('monitor.services.detail.restarts') }}</dt>
            <dd class="m-0 tabular-nums">{{ open.restarts }}</dd>
          </template>
          <template v-if="open.memoryBytes !== null">
            <dt class="text-text-2">{{ t('monitor.services.detail.memory') }}</dt>
            <dd class="m-0 tabular-nums">{{ bytes(open.memoryBytes) }}</dd>
          </template>
          <template v-if="open.lastResult !== null">
            <dt class="text-text-2">{{ t('monitor.services.detail.lastRun') }}</dt>
            <dd class="m-0">{{ t(`monitor.services.lastResult.${open.lastResult}`) }}</dd>
          </template>
          <dt class="text-text-2">{{ t('monitor.services.detail.watched') }}</dt>
          <dd class="m-0">
            {{ t(open.watched ? 'monitor.services.watchedYes' : 'monitor.services.watchedNo') }}
          </dd>
        </dl>
        <p
          v-if="restartable(open)"
          class="text-text-2 m-0 px-4 text-sm"
          data-testid="monitor.services.sheet.oldLibraries"
        >
          {{ t('monitor.services.oldLibraries') }}
        </p>
        <CommonSheetFooter class="flex-row justify-end gap-2">
          <CommonButton
            v-if="open.pinned"
            variant="secondary"
            data-testid="monitor.services.sheet.unpin"
            @click="unpin(open)"
            >{{ t('monitor.services.unpin') }}</CommonButton
          >
          <CommonButton
            v-if="restartable(open)"
            variant="secondary"
            data-testid="monitor.services.sheet.restart"
            @click="restart(open)"
            >{{ t('monitor.services.restart') }}</CommonButton
          >
          <CommonButton
            :disabled="open.logSourceIds.length === 0"
            :disabled-reason="open.logSourceIds.length === 0 ? t('monitor.services.noLogs') : null"
            data-testid="monitor.services.sheet.logs"
            @click="showLogs(open)"
            >{{ t('monitor.services.showLogs') }}</CommonButton
          >
        </CommonSheetFooter>
      </CommonSheetContent>
    </CommonSheet>
    <PlanDialog
      v-model:open="planOpen"
      area="restart"
      :server-id="server.serverId"
      :server-name="server.name"
      :make="make"
      :apply="apply"
      @started="onStarted"
    />
  </div>
</template>
