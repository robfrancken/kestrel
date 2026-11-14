<script setup lang="ts">
import { ArrowRight, Copy } from '@lucide/vue';
import type { MonitorPendingUpdate, MonitorServerDetail } from '@suite/contracts';
import {
  CommonBadge,
  CommonButton,
  CommonCard,
  CommonChip,
  CommonListCard,
  CommonMoreFold,
  CommonStatTile,
  type CommonStatusTone,
} from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { useNow } from '#app/shell/components/home/age';
import { useShell } from '#app/shell/use-shell';
import { ago, daysSince } from '#app/applets/monitor/shared/look';
import PlanDialog from '#app/applets/monitor/shared/PlanDialog.vue';
import { unitOf, useUpkeep } from '../composables/upkeep';
import { useMonitorServerStore } from '../stores/server';
import RebootStatus from './RebootStatus.vue';

// A server's Updates tab (monitor applet design §5.3, MON-13 to MON-15; board PulsarUpdates): what the server's own
// tools say is pending. Four stat tiles (security updates with the oldest one's wait, other updates, the kernel, and
// automatic updates); the security updates with `from → to` and how long each has waited, and Copy command, the exact
// line to run yourself (Phase 1 changes nothing, D19); the other updates folded; the Kernel card; the services still
// running old libraries; and when the package lists were last updated.
const props = defineProps<{ server: MonitorServerDetail }>();
const { t } = useI18n();
const ctx = useShell();
const store = useMonitorServerStore();
const now = useNow();
const tr = (key: string, params?: Record<string, unknown>, plural?: number): string =>
  ctx.i18n.t(key, params, plural);

const updates = computed(() => store.updates);
const security = computed(() => updates.value?.pending.filter((u) => u.security) ?? []);
const other = computed(() => updates.value?.pending.filter((u) => !u.security) ?? []);
const oldest = computed(() => {
  const first = security.value.map((u) => u.firstSeenAt).sort()[0];
  return first === undefined ? null : daysSince(first, now.value);
});
const kernel = computed((): { key: string; tone: CommonStatusTone } => {
  const k = updates.value?.kernel;
  if (k?.rebootRequired) return { key: 'reboot', tone: 'warning' };
  if (k?.pending) return { key: 'pending', tone: 'warning' };
  return { key: 'upToDate', tone: 'success' };
});
const shortKernel = (name: string | null | undefined): string => (name ?? '—').replace(/-generic$/, '');
const upToDate = computed(
  () => updates.value !== null && updates.value.pending.length === 0 && !updates.value.kernel.rebootRequired,
);
const DATE = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' });

async function copy(command: string): Promise<void> {
  await ctx.platform.clipboard.writeText(command);
  ctx.toasts.show({ kind: 'success', title: t('monitor.updates.copied') });
}
async function copyCommand(): Promise<void> {
  const command = updates.value?.copyCommand;
  if (command) await copy(command);
}
/**
 * needrestart below 3.8 without the distro's fix (CVE-2024-48990) isn't run as root, so the old libraries go unread
 * (access gap `needrestartOld`): upgrading it from the distro's archive installs the fixed build.
 */
const needrestartOld = computed(() => props.server.access.gaps.some((gap) => gap.gap === 'needrestartOld'));
const NEEDRESTART_FIX = 'sudo apt-get install --only-upgrade needrestart';
/** Automatic updates are {applet.deploy}'s to set up: its Provision tab, with the module ticked (§5.3). */
const turnOnAutomatic = (): void =>
  void ctx.commands
    .execute('deploy.openServer', { payload: { serverId: props.server.serverId, fix: 'unattendedUpgrades' } })
    .catch(() => undefined);
// Phase 3 (§4.9; MON-32 to MON-34): apply the security updates, reboot, or restart what needrestart lists, each as a
// plan behind the confirm gate (PlanDialog). A reboot then shows its state in the Kernel card.
const upkeep = useUpkeep(() => props.server.serverId);
const { area, planOpen, make, apply, onStarted } = upkeep;
const restartListed = (): void =>
  upkeep.open({ area: 'restart', units: (updates.value?.needsRestart.services ?? []).map(unitOf) });
const REBOOT_UNDER_WAY = new Set(['scheduled', 'goingDown', 'returning', 'verifying']);
const rebooting = computed(() => store.reboot !== null && REBOOT_UNDER_WAY.has(store.reboot.state));
const waited = (update: MonitorPendingUpdate): string => {
  const days = daysSince(update.firstSeenAt, now.value);
  return t('monitor.updates.waiting', { count: days }, days);
};
</script>

<template>
  <p v-if="!updates" class="text-text-2 m-0 text-sm" data-testid="monitor.updates.none">
    {{ t('monitor.updates.notRead') }}
  </p>
  <div v-else class="flex flex-col gap-4" data-testid="monitor.updates">
    <div class="grid grid-cols-2 gap-3 @3xl:grid-cols-4">
      <CommonStatTile
        :value="security.length"
        :label="t('monitor.updates.tile.security')"
        data-testid="monitor.updates.tile.security"
      >
        <CommonChip v-if="oldest !== null">{{
          t('monitor.overview.oldest', { count: oldest }, oldest)
        }}</CommonChip>
      </CommonStatTile>
      <CommonStatTile
        :value="other.length"
        :label="t('monitor.updates.tile.other')"
        data-testid="monitor.updates.tile.other"
      />
      <CommonStatTile
        :value="shortKernel(updates.kernel.running)"
        :label="t('monitor.updates.tile.kernel')"
        data-testid="monitor.updates.tile.kernel"
      >
        <CommonBadge :tone="kernel.tone">{{ t(`monitor.updates.kernelState.${kernel.key}`) }}</CommonBadge>
      </CommonStatTile>
      <CommonStatTile
        :value="t(updates.unattended.enabled ? 'monitor.updates.on' : 'monitor.updates.off')"
        :label="
          updates.unattended.lastRunAt
            ? t('monitor.updates.tile.automaticRan', {
                date: DATE.format(new Date(updates.unattended.lastRunAt)),
              })
            : t('monitor.updates.tile.automatic')
        "
        data-testid="monitor.updates.tile.automatic"
      >
        <CommonButton
          v-if="!updates.unattended.enabled"
          variant="secondary"
          size="sm"
          data-testid="monitor.updates.turnOnAutomatic"
          @click="turnOnAutomatic"
          >{{ t('monitor.updates.turnOn') }}</CommonButton
        >
      </CommonStatTile>
    </div>

    <p v-if="upToDate" class="text-text-2 m-0 py-4 text-center text-sm" data-testid="monitor.empty.upToDate">
      {{ t('monitor.empty.upToDate.title') }}
    </p>

    <CommonListCard
      v-if="security.length > 0"
      :title="t('monitor.updates.security')"
      :count="security.length"
      data-testid="monitor.updates.securityList"
    >
      <template v-if="updates.family === 'apt'" #action>
        <CommonButton
          size="sm"
          data-testid="monitor.updates.apply"
          @click="upkeep.open({ area: 'updates' })"
          >{{ t('monitor.updates.applySecurity') }}</CommonButton
        >
      </template>
      <ul role="list" class="m-0 flex list-none flex-col p-0">
        <li
          v-for="update in security"
          :key="update.name"
          class="border-line-faint flex flex-wrap items-center gap-x-3 gap-y-1 border-t px-3 py-2.5 text-sm first:border-t-0"
          :data-testid="`monitor.updates.row.${update.name}`"
        >
          <span class="text-text min-w-32 flex-1 font-medium" translate="no">{{ update.name }}</span>
          <span class="flex flex-wrap items-center gap-1.5">
            <CommonChip mono translate="no">{{ update.from }}</CommonChip>
            <ArrowRight class="text-text-3 size-3.5" aria-hidden="true" />
            <span class="sr-only">{{ t('monitor.updates.to') }}</span>
            <CommonChip mono translate="no">{{ update.to }}</CommonChip>
          </span>
          <span class="text-text-3 text-xs" translate="no">{{ update.origin }}</span>
          <span class="text-text-2 text-xs whitespace-nowrap">{{ waited(update) }}</span>
        </li>
      </ul>
      <div v-if="updates.copyCommand" class="mx-3 mt-2 mb-1 flex items-center gap-2">
        <code
          class="bg-neutral-soft text-text min-w-0 flex-1 truncate rounded-[8px] px-2.5 py-1.5 font-mono text-xs"
          translate="no"
          data-testid="monitor.updates.command"
          >{{ updates.copyCommand }}</code
        >
        <CommonButton
          variant="secondary"
          size="sm"
          data-testid="monitor.updates.copyCommand"
          @click="copyCommand"
          ><Copy aria-hidden="true" />{{ t('monitor.updates.copyCommand') }}</CommonButton
        >
      </div>
    </CommonListCard>

    <CommonMoreFold
      v-if="other.length > 0"
      :label="t('monitor.updates.otherCount', { count: other.length })"
      data-testid="monitor.updates.otherUpdates"
    >
      <ul role="list" class="m-0 flex list-none flex-col p-0">
        <li
          v-for="update in other"
          :key="update.name"
          class="flex flex-wrap items-center gap-x-3 gap-y-1 py-1.5 text-sm"
        >
          <span class="text-text min-w-32 flex-1" translate="no">{{ update.name }}</span>
          <CommonChip mono translate="no">{{ update.to }}</CommonChip>
          <CommonChip v-if="update.phased">{{ t('monitor.updates.phased') }}</CommonChip>
        </li>
      </ul>
    </CommonMoreFold>

    <div class="grid gap-4 @3xl:grid-cols-2">
      <CommonCard
        role="region"
        class="gap-0 p-5"
        :aria-label="t('monitor.updates.kernel')"
        data-testid="monitor.updates.kernel"
      >
        <h2 class="text-text m-0 mb-3 text-sm font-semibold">{{ t('monitor.updates.kernel') }}</h2>
        <dl class="m-0 grid grid-cols-[auto_1fr] items-center gap-x-6 gap-y-2.5 text-sm">
          <dt class="text-text-2">{{ t('monitor.updates.running') }}</dt>
          <dd class="m-0">
            <CommonChip mono translate="no">{{ updates.kernel.running }}</CommonChip>
          </dd>
          <dt class="text-text-2">{{ t('monitor.updates.installed') }}</dt>
          <dd class="m-0">
            <CommonChip mono translate="no">{{ updates.kernel.newestInstalled ?? '—' }}</CommonChip>
          </dd>
          <dt class="text-text-2">{{ t('monitor.updates.pending') }}</dt>
          <dd class="m-0">{{ updates.kernel.pending ?? t('monitor.updates.noneWord') }}</dd>
          <dt class="text-text-2">{{ t('monitor.updates.reboot') }}</dt>
          <dd class="m-0 flex flex-wrap items-center gap-1.5">
            <CommonBadge :tone="updates.kernel.rebootRequired ? 'warning' : 'success'">{{
              t(updates.kernel.rebootRequired ? 'monitor.updates.required' : 'monitor.updates.notRequired')
            }}</CommonBadge>
          </dd>
          <template v-if="updates.kernel.rebootPackages.length > 0">
            <dt class="text-text-2">{{ t('monitor.updates.askedBy') }}</dt>
            <dd class="m-0 flex flex-wrap gap-1.5">
              <CommonChip v-for="name in updates.kernel.rebootPackages" :key="name" mono translate="no">{{
                name
              }}</CommonChip>
            </dd>
          </template>
          <template v-if="updates.kernel.livepatch">
            <dt class="text-text-2">{{ t('monitor.updates.livepatch') }}</dt>
            <dd class="m-0">{{ t(`monitor.updates.livepatchState.${updates.kernel.livepatch}`) }}</dd>
          </template>
        </dl>
        <div class="border-line-faint mt-4 flex flex-col gap-3 border-t pt-3">
          <RebootStatus v-if="store.reboot" :reboot="store.reboot" :server-name="server.name" />
          <CommonButton
            v-if="!rebooting"
            :variant="updates.kernel.rebootRequired ? 'default' : 'secondary'"
            size="sm"
            class="self-start"
            data-testid="monitor.updates.reboot"
            @click="upkeep.open({ area: 'reboot' })"
            >{{ t('monitor.updates.rebootAction') }}</CommonButton
          >
        </div>
      </CommonCard>
      <CommonCard
        role="region"
        class="gap-0 p-5"
        :aria-label="t('monitor.updates.oldLibraries')"
        data-testid="monitor.updates.oldLibraries"
      >
        <h2 class="text-text m-0 mb-3 text-sm font-semibold">
          {{ t('monitor.updates.oldLibraries')
          }}<span class="text-text-3 ml-1.5 font-normal">{{ updates.needsRestart.services.length }}</span>
        </h2>
        <template v-if="needrestartOld">
          <p class="text-text-2 m-0 text-sm" data-testid="monitor.updates.needrestartOld">
            {{ t('monitor.updates.needrestartOld') }}
          </p>
          <div v-if="updates.family === 'apt'" class="mt-2 flex items-center gap-2">
            <code
              class="bg-neutral-soft text-text min-w-0 flex-1 truncate rounded-[8px] px-2.5 py-1.5 font-mono text-xs"
              translate="no"
              >{{ NEEDRESTART_FIX }}</code
            >
            <CommonButton
              variant="secondary"
              size="sm"
              data-testid="monitor.updates.copyNeedrestartFix"
              @click="copy(NEEDRESTART_FIX)"
              ><Copy aria-hidden="true" />{{ t('monitor.updates.copyCommand') }}</CommonButton
            >
          </div>
        </template>
        <p v-else-if="!updates.needsRestart.checked" class="text-text-2 m-0 text-sm">
          {{ t('monitor.updates.needrestartMissing') }}
        </p>
        <p v-else-if="updates.needsRestart.services.length === 0" class="text-text-2 m-0 text-sm">
          {{ t('monitor.updates.noOldLibraries') }}
        </p>
        <template v-else>
          <div class="flex flex-wrap gap-1.5">
            <CommonChip v-for="name in updates.needsRestart.services" :key="name" mono translate="no">{{
              name
            }}</CommonChip>
          </div>
          <p class="text-text-3 m-0 mt-2 text-xs">{{ t('monitor.updates.fromNeedrestart') }}</p>
          <CommonButton
            variant="secondary"
            size="sm"
            class="mt-3 self-start"
            data-testid="monitor.updates.restart"
            @click="restartListed"
            >{{ t('monitor.updates.restartAction') }}</CommonButton
          >
        </template>
      </CommonCard>
    </div>
    <p v-if="updates.listsUpdatedAt" class="text-text-3 m-0 text-xs" data-testid="monitor.updates.lists">
      {{ t('monitor.updates.listsUpdated', { ago: ago(updates.listsUpdatedAt, now, tr) }) }}
    </p>
    <PlanDialog
      v-model:open="planOpen"
      :area="area"
      :server-id="server.serverId"
      :server-name="server.name"
      :make="make"
      :apply="apply"
      @started="onStarted"
    />
  </div>
</template>
