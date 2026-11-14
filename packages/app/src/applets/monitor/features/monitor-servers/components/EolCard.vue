<script setup lang="ts">
import {
  MONITOR_FEED_HOSTS,
  type MonitorEolItem,
  type MonitorEolList,
  type MonitorEolStatus,
} from '@suite/contracts';
import { CommonBadge, CommonButton, CommonChip, CommonListCard, type CommonStatusTone } from '@suite/ui-kit';
import { useI18n } from 'vue-i18n';

import { useMonitorSecurityStore } from '../stores/security';

// End of life (monitor applet design §4.7, §5.3; MON-25): plain rows, one per product, with the installed version, where
// it came from (a distro build follows the OS release; a PPA or upstream build follows upstream), its status as a
// badge and the date it ends or ended, and for an upstream build behind it, the latest patch. With end-of-life data
// off, what is installed shows without dates, and the card says what turning it on asks, and of which host.
defineProps<{ eol: MonitorEolList | null }>();
const { t } = useI18n();
const store = useMonitorSecurityStore();

const TONES: Record<MonitorEolStatus, CommonStatusTone> = {
  supported: 'success',
  securityOnly: 'warning',
  endingSoon: 'warning',
  ended: 'danger',
  unknown: 'neutral',
};
const DATE = new Intl.DateTimeFormat(undefined, { month: 'short', year: 'numeric' });
function when(item: MonitorEolItem): string | null {
  if (item.eolFrom === null) return null;
  const date = DATE.format(new Date(item.eolFrom));
  return t(item.status === 'ended' ? 'monitor.eol.ended' : 'monitor.eol.until', { date });
}
const turnOn = (): void => void store.setFeeds({ endOfLife: true });
</script>

<template>
  <CommonListCard :title="t('monitor.eol.title')" data-testid="monitor.eol">
    <div v-if="!store.endOfLifeData" class="flex flex-wrap items-center gap-3 px-3 pb-2">
      <p class="text-text-2 m-0 flex-1 text-sm" data-testid="monitor.eol.off">
        {{ t('monitor.eol.off', { host: MONITOR_FEED_HOSTS.endOfLife }) }}
      </p>
      <CommonButton variant="secondary" size="sm" data-testid="monitor.eol.turnOn" @click="turnOn">{{
        t('monitor.eol.turnOn')
      }}</CommonButton>
    </div>
    <p
      v-if="!eol || eol.items.length === 0"
      class="text-text-2 m-0 px-3 py-2.5 text-sm"
      data-testid="monitor.eol.none"
    >
      {{ t('monitor.eol.none') }}
    </p>
    <ul v-else role="list" class="m-0 flex list-none flex-col p-0">
      <li
        v-for="item in eol.items"
        :key="`${item.where.kind}:${item.product}`"
        class="border-line-faint flex flex-wrap items-center gap-x-3 gap-y-1 border-t px-3 py-2.5 text-sm first:border-t-0"
        :data-testid="`monitor.eol.row.${item.product}`"
      >
        <span class="flex min-w-40 flex-1 flex-col gap-1">
          <span class="flex items-center gap-2">
            <span class="text-text font-medium">{{ t(`monitor.eol.product.${item.product}`) }}</span>
            <CommonChip mono translate="no">{{ item.version }}</CommonChip>
          </span>
          <span class="text-text-3 text-xs">{{ t(`monitor.eol.origin.${item.origin}`) }}</span>
          <span v-if="item.latest" class="text-text-3 text-xs">{{
            t('monitor.eol.latest', { latest: item.latest, version: item.version })
          }}</span>
        </span>
        <span v-if="eol.dataAt !== null && when(item)" class="text-text-2 text-xs">{{ when(item) }}</span>
        <CommonBadge v-if="eol.dataAt !== null" :tone="TONES[item.status]">{{
          t(`monitor.eol.status.${item.status}`)
        }}</CommonBadge>
      </li>
    </ul>
  </CommonListCard>
</template>
