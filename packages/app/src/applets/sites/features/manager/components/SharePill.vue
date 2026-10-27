<script setup lang="ts">
import type { Site, SiteShare } from '@suite/contracts';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import StatusPill from '#app/shared/components/StatusPill.vue';
import { minutesLeft, useShareClock } from '../composables/shares';
import { useSharesStore } from '../stores/shares';

// The header's pill while a site is shared (local sites Phase 3 plan §3.4): a warning, never easy to miss, with the
// minutes left and whether visitors are recorded. It opens the Share dialog, which has the URL, Copy, the QR code and
// Stop.
const props = defineProps<{ site: Site; share: SiteShare }>();
const { t } = useI18n();
const store = useSharesStore();
const now = useShareClock();
const label = computed(() => {
  const state =
    props.share.state === 'starting'
      ? t('sites.share.pillStarting')
      : t('sites.share.pill', { minutes: minutesLeft(props.share, now.value) });
  return props.share.recordingVisitors ? `${state} ${t('sites.share.pillRecording')}` : state;
});
</script>

<template>
  <button
    type="button"
    class="focus-visible:ring-ring shrink-0 rounded-full outline-none focus-visible:ring-2"
    :title="t('sites.share.pillTitle')"
    data-testid="sites.header.sharedPill"
    @click="store.open(site.id, true)"
  >
    <StatusPill tone="warning" :label="label" />
  </button>
</template>
