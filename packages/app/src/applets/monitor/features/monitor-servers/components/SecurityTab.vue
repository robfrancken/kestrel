<script setup lang="ts">
import type { MonitorScope, MonitorServerDetail } from '@suite/contracts';
import {
  CommonBadge,
  CommonButton,
  CommonChip,
  CommonNotice,
  CommonSegmented,
  CommonStatTile,
} from '@suite/ui-kit';
import { computed, onUnmounted, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { errorText } from '#app/shared/error-text';
import { useNow } from '#app/shell/components/home/age';
import { useShell } from '#app/shell/use-shell';
import PlanDialog from '#app/applets/monitor/shared/PlanDialog.vue';
import { useUpkeep } from '../composables/upkeep';
import { useMonitorSecurityStore } from '../stores/security';
import { useMonitorServerStore } from '../stores/server';
import CertificatesCard from './CertificatesCard.vue';
import EolCard from './EolCard.vue';
import HardeningCard from './HardeningCard.vue';
import OptInCard from './OptInCard.vue';
import ScanLine from './ScanLine.vue';
import VulnList from './VulnList.vue';
import VulnSheet from './VulnSheet.vue';

// A server's Security tab (monitor applet design §5.3 Security, §4.6–§4.8; MON-20 to MON-28): the scan's state with
// Scan now; with vulnerability data off, the opt-in card that says what is sent where; on, four stat tiles
// (vulnerabilities with how many a fix awaits, hardening findings, past end of life, the soonest certificate expiry),
// a filter by layer (the server's OS, the live release's backend and front-end, the linked Project's lockfiles, which
// only that filter shows) and the findings, each opening its sheet. Hardening, end of life and certificates are read on the server, so they show either way.
const props = defineProps<{ server: MonitorServerDetail }>();
const { t } = useI18n();
const ctx = useShell();
const store = useMonitorSecurityStore();
const now = useNow();

watch(
  () => [props.server.serverId, props.server.links[0]?.projectId ?? null] as const,
  ([serverId, projectId]) => void store.open({ serverId }, projectId),
  { immediate: true },
);
onUnmounted(() => store.close());
// A scan or an ignore changes the counts: the tab's pill follows them.
const serverStore = useMonitorServerStore();
watch(
  () => store.counts,
  (counts) => {
    if (store.loaded) serverStore.vulnCounts = counts;
  },
);

type Filter = 'all' | MonitorScope;
const filter = shallowRef<Filter>('all');
const openFinding = shallowRef<string | null>(null);
const filters = computed(() =>
  (['all', 'os', 'backend', 'frontend', ...(store.projectId ? (['project'] as const) : [])] as const).map(
    (value) => ({
      value,
      label: t(`monitor.security.filter.${value}`),
    }),
  ),
);
/** The server's own findings: All, the tiles and the tab's pill count these; the linked Project's show under Project. */
const own = computed(() => store.findings.filter((f) => f.scope !== 'project'));
const shown = computed(() =>
  filter.value === 'all' ? own.value : store.findings.filter((f) => f.scope === filter.value),
);

const open = computed(() => own.value.filter((f) => f.status === 'open'));
const fixable = computed(
  () => open.value.filter((f) => f.fixRoute === 'applyUpdates' || f.fixRoute === 'deploy').length,
);
const severe = computed(() => ({
  critical: open.value.filter((f) => f.severity === 'critical').length,
  high: open.value.filter((f) => f.severity === 'high').length,
}));
const hardeningOpen = computed(
  () => (store.hardening?.findings ?? []).filter((f) => f.status === 'open').length,
);
const ended = computed(() => (store.eol?.items ?? []).filter((item) => item.status === 'ended').length);
const endingSoon = computed(
  () => (store.eol?.items ?? []).filter((item) => item.status === 'endingSoon').length,
);
const soonest = computed((): number | null => {
  const dates = (store.certificates?.certificates ?? [])
    .map((cert) => cert.expiresAt)
    .filter((at): at is string => at !== null)
    .map((at) => Math.floor((Date.parse(at) - now.value.getTime()) / 86_400_000));
  return dates.length === 0 ? null : Math.min(...dates);
});

// Phase 3 (§4.9, MON-32): open OS findings a pending update fixes offer Apply security updates…, the Updates tab's plan
// behind the confirm gate; a finding's sheet offers it too, and closes for it.
const upkeep = useUpkeep(() => props.server.serverId);
const { planOpen, make, apply, onStarted } = upkeep;
const installable = computed(() => open.value.filter((f) => f.fixRoute === 'applyUpdates').length);
function applyUpdates(): void {
  openFinding.value = null;
  upkeep.open({ area: 'updates' });
}
</script>

<template>
  <div class="flex flex-col gap-4" data-testid="monitor.security">
    <ScanLine />
    <CommonNotice v-if="store.loadError" tone="danger" data-testid="monitor.security.loadFailed">{{
      t('monitor.security.loadFailed', { reason: errorText(store.loadError, ctx.i18n) })
    }}</CommonNotice>

    <OptInCard v-if="!store.vulnerabilityData" />
    <template v-else>
      <div class="grid grid-cols-2 gap-3 @3xl:grid-cols-4">
        <CommonStatTile
          :value="open.length"
          :label="t('monitor.security.tile.vulns')"
          data-testid="monitor.security.tile.vulns"
        >
          <span class="flex flex-wrap gap-1.5">
            <CommonBadge v-if="severe.critical > 0" tone="danger">{{
              t('monitor.security.critical', { count: severe.critical })
            }}</CommonBadge>
            <CommonBadge v-if="severe.high > 0" tone="warning">{{
              t('monitor.security.high', { count: severe.high })
            }}</CommonBadge>
            <CommonChip v-if="fixable > 0">{{
              t('monitor.security.fixable', { count: fixable })
            }}</CommonChip>
          </span>
        </CommonStatTile>
        <CommonStatTile
          :value="hardeningOpen"
          :label="t('monitor.security.tile.hardening')"
          data-testid="monitor.security.tile.hardening"
        />
        <CommonStatTile
          :value="ended"
          :label="t('monitor.security.tile.eol')"
          data-testid="monitor.security.tile.eol"
        >
          <CommonChip v-if="endingSoon > 0">{{
            t('monitor.security.endingSoon', { count: endingSoon })
          }}</CommonChip>
        </CommonStatTile>
        <CommonStatTile
          :value="
            soonest === null
              ? '—'
              : t('monitor.security.days', { count: Math.max(soonest, 0) }, Math.max(soonest, 0))
          "
          :label="t('monitor.security.tile.certs')"
          data-testid="monitor.security.tile.certs"
        />
      </div>
      <div class="flex flex-wrap items-center justify-between gap-3">
        <CommonSegmented
          :model-value="filter"
          :options="filters"
          class="self-start"
          :aria-label="t('monitor.security.filter.label')"
          data-testid="monitor.security.filter"
          @update:model-value="(value: string) => (filter = value as Filter)"
        />
        <CommonButton
          v-if="installable > 0"
          size="sm"
          data-testid="monitor.security.apply"
          @click="applyUpdates"
          >{{ t('monitor.security.applyUpdates') }}</CommonButton
        >
      </div>
      <VulnList :findings="shown" @open="(id) => (openFinding = id)" />
    </template>

    <HardeningCard :server-id="server.serverId" :hardening="store.hardening" />
    <div class="grid gap-4 @3xl:grid-cols-2">
      <EolCard :eol="store.eol" />
      <CertificatesCard :certificates="store.certificates" />
    </div>
    <VulnSheet
      v-model:finding-id="openFinding"
      :findings="store.findings"
      :server="server"
      @changed="store.refresh()"
      @apply-updates="applyUpdates"
    />
    <PlanDialog
      v-model:open="planOpen"
      area="updates"
      :server-id="server.serverId"
      :server-name="server.name"
      :make="make"
      :apply="apply"
      @started="onStarted"
    />
  </div>
</template>
