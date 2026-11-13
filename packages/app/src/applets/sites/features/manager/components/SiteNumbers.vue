<script setup lang="ts">
import type { Site } from '@suite/contracts';
import { CircleAlert, Gauge, Timer } from '@lucide/vue';
import { CommonBadge, CommonChip, CommonSparkline, CommonStatTile } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { useNow } from '#app/shell/components/home/age';
import { errorsToday, perMinute, slowest } from '../composables/request-stats';
import { useRequestStatsStore } from '../stores/request-stats';

// The Overview's request numbers (board OutSite v2): requests a minute with a trend, server errors today with the
// most common one as a badge, and the slowest request with its slow queries, from the newest recorded requests. Nothing
// shows until the site has recorded some.
const props = defineProps<{ site: Site }>();
const { t } = useI18n();
const stats = useRequestStatsStore();
const now = useNow();

const items = computed(() => (stats.siteId === props.site.id ? stats.items : []));
const minute = computed(() => perMinute(items.value, now.value.getTime()));
const errors = computed(() => errorsToday(items.value, now.value));
const slow = computed(() => slowest(items.value));
</script>

<template>
  <div v-if="items.length > 0" class="flex flex-wrap gap-3" data-testid="sites.overview.numbers">
    <CommonStatTile
      class="min-w-[200px] flex-1"
      :value="minute.count"
      :label="t('sites.overview.numbers.perMinute')"
      applet="sites"
      data-testid="sites.overview.numbers.perMinute"
    >
      <template #icon><Gauge aria-hidden="true" /></template>
      <CommonSparkline :values="minute.trend" applet="sites" :width="96" />
    </CommonStatTile>
    <CommonStatTile
      class="min-w-[200px] flex-1"
      :value="errors.count"
      :label="t('sites.overview.numbers.errorsToday')"
      :tone="errors.count > 0 ? 'danger' : undefined"
      data-testid="sites.overview.numbers.errors"
    >
      <template #icon><CircleAlert aria-hidden="true" /></template>
      <CommonBadge v-if="errors.top" tone="danger" class="max-w-full" translate="no">
        <span class="truncate">{{ t('sites.overview.numbers.errorOn', errors.top) }}</span>
      </CommonBadge>
    </CommonStatTile>
    <CommonStatTile
      v-if="slow"
      class="min-w-[200px] flex-1"
      :value="t('sites.overview.numbers.ms', { n: slow.ms })"
      :label="t('sites.overview.numbers.slowest')"
      applet="sites"
      data-testid="sites.overview.numbers.slowest"
    >
      <template #icon><Timer aria-hidden="true" /></template>
      <CommonBadge v-if="slow.slowQueries > 0" tone="warning">{{
        t('sites.overview.numbers.slowQueries', { n: slow.slowQueries }, slow.slowQueries)
      }}</CommonBadge>
      <CommonChip v-else mono class="max-w-full" translate="no"
        ><span class="truncate">{{ slow.path }}</span></CommonChip
      >
    </CommonStatTile>
  </div>
</template>
