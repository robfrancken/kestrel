<script setup lang="ts">
import type { Settings } from '@suite/contracts';
import { CommonCard, CommonSegmented, CommonSettingRow } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import SettingNumberField from '#app/shared/components/SettingNumberField.vue';
import { useSettingsStore } from '#app/shell/stores/settings';

// Settings → {applet.monitor} → Logs (monitor applet design §5.4): how long log lines stay on this computer, how much
// each server may keep, and which access-log lines are kept (only errors by default: the rest feed the request counts).
const { t } = useI18n();
const settings = useSettingsStore();
const ACCESS = [
  'none',
  'errors',
  '4xx',
  'all',
] as const satisfies readonly Settings['monitor.logs.accessLines'][];
const access = computed(() => settings.settings['monitor.logs.accessLines']);
</script>

<template>
  <CommonCard class="gap-0 px-4 py-1" data-testid="monitor.settings.logs">
    <SettingNumberField
      setting-key="monitor.logs.retentionDays"
      testid="monitor.settings.monitor.logs.retentionDays"
      :min="1"
      :max="90"
      :invalid-text="t('monitor.settings.between', { min: 1, max: 90 })"
    />
    <SettingNumberField
      setting-key="monitor.logs.maxMiB"
      testid="monitor.settings.monitor.logs.maxMiB"
      :min="50"
      :max="4096"
      :invalid-text="t('monitor.settings.between', { min: 50, max: 4096 })"
    />
    <CommonSettingRow
      :label="t('settings.setting.monitor.logs.accessLines.label')"
      :help="t('settings.setting.monitor.logs.accessLines.description')"
      data-setting-key="monitor.logs.accessLines"
    >
      <template #default="{ labelId, describedBy }">
        <CommonSegmented
          :model-value="access"
          :options="ACCESS.map((value) => ({ value, label: t(`monitor.settings.access.${value}`) }))"
          :aria-labelledby="labelId"
          :aria-describedby="describedBy"
          data-testid="monitor.settings.monitor.logs.accessLines"
          @update:model-value="
            (value) =>
              void settings.set('monitor.logs.accessLines', value as Settings['monitor.logs.accessLines'])
          "
        />
      </template>
    </CommonSettingRow>
  </CommonCard>
</template>
