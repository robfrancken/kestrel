<script setup lang="ts">
import { MONITOR_FEED_HOSTS } from '@suite/contracts';
import { CommonButton, CommonCard, CommonCheckbox } from '@suite/ui-kit';
import { shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { useMonitorSecurityStore } from '../stores/security';

// The first-run card of the Security tab and the Dependencies page (monitor applet design §4.15 "First use", §5.3;
// MON-20): before anything is sent, it says what goes to which host. Vulnerability checks send OSV the public packages'
// ecosystem, name and version, merged across servers and Projects; end-of-life dates ask endoflife.date for release
// dates only. Both are this computer's settings, off by default; Settings turns either off again.
const { t } = useI18n();
const store = useMonitorSecurityStore();
const endOfLife = shallowRef(true);
const busy = shallowRef(false);

async function turnOn(): Promise<void> {
  if (busy.value) return;
  busy.value = true;
  try {
    await store.setFeeds({ osv: true, ...(endOfLife.value ? { endOfLife: true } : {}) });
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <CommonCard class="flex flex-col gap-3 p-5" data-testid="monitor.security.optInCard">
    <h2 class="text-text m-0 text-base font-semibold">{{ t('monitor.security.optIn.title') }}</h2>
    <p class="text-text m-0 text-sm" data-testid="monitor.security.optIn.what">
      {{ t('monitor.security.optIn.what', { host: MONITOR_FEED_HOSTS.osv }) }}
    </p>
    <p class="text-text-2 m-0 text-sm">{{ t('monitor.security.optIn.never') }}</p>
    <label class="text-text flex cursor-pointer items-start gap-2.5 text-sm">
      <CommonCheckbox
        :model-value="endOfLife"
        class="mt-0.5"
        data-testid="monitor.security.optIn.endOfLife"
        @update:model-value="(checked: boolean | 'indeterminate') => (endOfLife = checked === true)"
      />{{ t('monitor.security.optIn.endOfLife', { host: MONITOR_FEED_HOSTS.endOfLife }) }}
    </label>
    <p class="text-text-3 m-0 text-xs">{{ t('monitor.security.optIn.local') }}</p>
    <CommonButton class="self-start" :disabled="busy" data-testid="monitor.security.optIn" @click="turnOn">{{
      t('monitor.security.optIn.action')
    }}</CommonButton>
  </CommonCard>
</template>
