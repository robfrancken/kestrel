<script setup lang="ts">
import { ShieldAlert } from '@lucide/vue';
import {
  MONITOR_HARDENING_IDS,
  type MonitorHardening,
  type MonitorHardeningFinding,
  type MonitorHardeningId,
} from '@suite/contracts';
import {
  CommonBadge,
  CommonButton,
  CommonChip,
  CommonIconTile,
  CommonListCard,
  CommonMoreFold,
} from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { severityTone } from '#app/applets/monitor/shared/look';
import { useShell } from '#app/shell/use-shell';

// A server's hardening checks (monitor applet design §4.8, §5.3; MON-26): each open finding leads with a small status
// tile in its severity's tone, then the check, its subject (a port, a user, an app) and a severity badge, and either Fix
// in {applet.deploy} (its Provision tab with the module set, through deploy.openServer's `fix`; nothing is applied),
// Open environment for the app's debug mode, or How to fix. Passing checks fold into one line; the checks the login
// couldn't run say so.
const props = defineProps<{ serverId: string; hardening: MonitorHardening | null }>();
const { t } = useI18n();
const ctx = useShell();

const RANK = { high: 0, medium: 1, low: 2, info: 3 } as const;
const open = computed(() =>
  (props.hardening?.findings ?? [])
    .filter((f) => f.status === 'open')
    .sort((a, b) => RANK[a.severity] - RANK[b.severity]),
);
const passing = computed((): MonitorHardeningId[] => {
  const h = props.hardening;
  if (!h || h.checkedAt === null) return [];
  const failing = new Set(open.value.map((f) => f.id));
  return MONITOR_HARDENING_IDS.filter((id) => !failing.has(id) && !h.unread.includes(id));
});
const unread = computed(() =>
  (props.hardening?.unread ?? []).map((id) => t(`monitor.hardening.check.${id}.name`)).join(', '),
);

const fix = (finding: MonitorHardeningFinding): void =>
  void ctx.commands
    .execute('deploy.openServer', { payload: { serverId: props.serverId, fix: finding.fix } })
    .catch(() => undefined);
const openEnvironment = (target: NonNullable<MonitorHardeningFinding['target']>): void =>
  void ctx.commands
    .execute('deploy.openTarget', {
      projectId: target.projectId,
      environmentKey: target.environmentKey,
      payload: {},
    })
    .catch(() => undefined);
</script>

<template>
  <CommonListCard :title="t('monitor.hardening.title')" :count="open.length" data-testid="monitor.hardening">
    <p
      v-if="!hardening || hardening.checkedAt === null"
      class="text-text-2 m-0 px-3 py-2.5 text-sm"
      data-testid="monitor.hardening.none"
    >
      {{ t('monitor.hardening.none') }}
    </p>
    <ul v-else role="list" class="m-0 flex list-none flex-col p-0">
      <li
        v-for="finding in open"
        :key="finding.id"
        class="border-line-faint flex flex-wrap items-start gap-3 border-t px-3 py-2.5 text-sm first:border-t-0"
        :data-testid="`monitor.hardening.row.${finding.id}`"
      >
        <CommonIconTile :size="30" :tone="severityTone(finding.severity)"
          ><ShieldAlert aria-hidden="true"
        /></CommonIconTile>
        <span class="flex min-w-48 flex-1 flex-col gap-1">
          <span class="flex flex-wrap items-center gap-2">
            <span class="text-text font-medium">{{ t(`monitor.hardening.check.${finding.id}.title`) }}</span>
            <CommonChip v-if="finding.subject" mono translate="no">{{ finding.subject }}</CommonChip>
          </span>
          <CommonMoreFold
            v-if="!finding.fix && !finding.target"
            :label="t('monitor.hardening.howTo')"
            :data-testid="`monitor.hardening.howTo.${finding.id}`"
          >
            <p class="text-text-2 m-0 text-sm">{{ t(`monitor.hardening.check.${finding.id}.howTo`) }}</p>
          </CommonMoreFold>
        </span>
        <span class="flex items-center gap-2">
          <CommonBadge :tone="severityTone(finding.severity)">{{
            t(`monitor.severity.${finding.severity}`)
          }}</CommonBadge>
          <CommonButton
            v-if="finding.fix"
            variant="secondary"
            size="sm"
            :data-testid="`monitor.hardening.fix.${finding.id}`"
            @click="fix(finding)"
            >{{ t('monitor.hardening.fix') }}</CommonButton
          >
          <CommonButton
            v-else-if="finding.target"
            variant="secondary"
            size="sm"
            :data-testid="`monitor.hardening.openEnvironment.${finding.id}`"
            @click="openEnvironment(finding.target)"
            >{{ t('monitor.hardening.openEnvironment') }}</CommonButton
          >
        </span>
      </li>
    </ul>
    <div v-if="passing.length > 0 || unread" class="flex flex-col gap-2 px-3 pt-2">
      <CommonMoreFold
        v-if="passing.length > 0"
        :label="t('monitor.hardening.passing', { count: passing.length }, passing.length)"
        data-testid="monitor.hardening.passing"
      >
        <ul role="list" class="m-0 flex list-none flex-col gap-1 p-0">
          <li v-for="id in passing" :key="id" class="text-text-2 text-sm">
            {{ t(`monitor.hardening.check.${id}.name`) }}
          </li>
        </ul>
      </CommonMoreFold>
      <p v-if="unread" class="text-text-3 m-0 text-xs" data-testid="monitor.hardening.unread">
        {{ t('monitor.hardening.unread', { checks: unread }) }}
      </p>
    </div>
  </CommonListCard>
</template>
