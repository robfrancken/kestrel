<script setup lang="ts">
import { CommonBadge } from '@suite/ui-kit';
import { useI18n } from 'vue-i18n';

import type { resultCounts } from '../composables/model';

// The tested results as badges (UI design pass v2, boards AirSession and AirFinish): passed, failed, blocked and not
// applicable, each shown only when it has steps; `untested` adds the steps not tested yet. Each badge's test id is
// `<prefix>.<result>`.
defineProps<{ counts: ReturnType<typeof resultCounts>; untested?: boolean; prefix: string }>();
const { t } = useI18n();

const BADGES = [
  { key: 'pass', tone: 'success' },
  { key: 'fail', tone: 'danger' },
  { key: 'blocked', tone: 'warning' },
  { key: 'na', tone: 'neutral' },
] as const;
</script>

<template>
  <div class="flex flex-wrap gap-1.5">
    <template v-for="badge in BADGES" :key="badge.key">
      <CommonBadge v-if="counts[badge.key] > 0" :tone="badge.tone" :data-testid="`${prefix}.${badge.key}`">{{
        t(`review.steps.${badge.key}`, { n: counts[badge.key] })
      }}</CommonBadge>
    </template>
    <CommonBadge v-if="untested && counts.left > 0" tone="neutral" :data-testid="`${prefix}.left`">{{
      t('review.steps.notTested', { n: counts.left })
    }}</CommonBadge>
  </div>
</template>
