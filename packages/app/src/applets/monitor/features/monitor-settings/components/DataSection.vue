<script setup lang="ts">
import { CommonButton, CommonCard, CommonSettingRow } from '@suite/ui-kit';
import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';

// Settings → {applet.monitor} → Data (monitor applet design §5.4): Delete all monitoring data… asks first, then deletes
// every watched server's history, lines, groups and alerts from this computer; watching goes on from empty.
const { t } = useI18n();
const ctx = useShell();

async function deleteAll(): Promise<void> {
  const yes = await ctx.dialogs.confirm({
    title: t('monitor.settings.deleteAll.title'),
    message: t('monitor.settings.deleteAll.message'),
    confirmLabel: t('monitor.settings.deleteAll.confirm'),
    destructive: true,
  });
  if (!yes) return;
  const { watched } = await ctx.core.monitor.servers.list({});
  await Promise.all(
    watched.map((server) => ctx.core.monitor.servers.deleteData({ serverId: server.serverId })),
  );
  ctx.toasts.show({
    kind: 'success',
    title: t('monitor.settings.deleteAll.done', { count: watched.length }, watched.length),
  });
}
</script>

<template>
  <CommonCard class="gap-0 px-4 py-1" data-testid="monitor.settings.data">
    <CommonSettingRow
      :label="t('monitor.settings.deleteAll.label')"
      :help="t('monitor.settings.deleteAll.help')"
    >
      <CommonButton
        variant="outline"
        class="text-danger"
        data-testid="monitor.settings.deleteAll"
        @click="deleteAll"
        >{{ t('monitor.settings.deleteAll.button') }}</CommonButton
      >
    </CommonSettingRow>
  </CommonCard>
</template>
