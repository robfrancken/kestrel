<script setup lang="ts">
import { ICONS } from '#app/shared/icons';
import { CommonButton } from '@suite/ui-kit';
import { useI18n } from 'vue-i18n';

import { useCore, useShell } from '#app/shell/use-shell';
import SettingRow from './controls/SettingRow.vue';

// History (WP 2.7 item 3): retention and size limits, and "Clear all history" after a confirmation.
const shell = useShell();
const core = useCore();
const { t } = useI18n();

// Set before the confirm, so a double press asks, and clears, once.
let clearing = false;

async function clearAll(): Promise<void> {
  if (clearing) return;
  clearing = true;
  try {
    const ok = await shell.dialogs.confirm({
      title: t('settings.history.clearTitle'),
      message: t('settings.history.clearMessage'),
      confirmLabel: t('settings.history.clearConfirm'),
      destructive: true,
    });
    if (!ok) return;
    await core.history.clear({});
    shell.toasts.show({ kind: 'success', title: t('settings.history.cleared') });
  } finally {
    clearing = false;
  }
}
</script>

<template>
  <div class="flex flex-col gap-4" data-testid="settings.history">
    <SettingRow setting-key="history.retentionDays" />
    <SettingRow setting-key="history.maxEntries" />
    <CommonButton
      variant="destructive"
      class="self-start"
      data-testid="settings.history.clear"
      @click="clearAll().catch(() => undefined)"
    >
      <component :is="ICONS.clear" />{{ t('settings.history.clear') }}
    </CommonButton>
  </div>
</template>
