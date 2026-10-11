<script setup lang="ts">
import { Copy, FolderOpen, TriangleAlert } from '@lucide/vue';
import { CommonAlert, CommonAlertDescription, CommonButton } from '@suite/ui-kit';
import { computed, onMounted, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { useCore, useShell } from '../../../shell/use-shell';
import SettingRow from './controls/SettingRow.vue';

// Privacy and diagnostics (WP 2.7 item 3, APP-7): what the app sends, the log level and folder, diagnostics for bug
// reports (redacted by the core), and the real secret-storage status from `app.info`.
type AppInfo = Awaited<ReturnType<ReturnType<typeof useCore>['app']['info']>>;

const shell = useShell();
const core = useCore();
const { t } = useI18n();
const info = shallowRef<AppInfo | null>(null);

onMounted(async () => {
  info.value = await core.app.info().catch(() => null);
});

const logsPath = computed(() => {
  if (!info.value) return null;
  const sep = info.value.platform === 'win32' ? '\\' : '/';
  return `${info.value.dataDir.replace(/[\\/]+$/, '')}${sep}logs`;
});

async function copyDiagnostics(): Promise<void> {
  try {
    const { text } = await core.app.diagnostics();
    await shell.platform.clipboard.writeText(text);
    shell.toasts.show({ kind: 'success', title: t('settings.privacy.copied') });
  } catch (cause) {
    shell.toasts.show({
      kind: 'error',
      title: t('settings.privacy.copyFailed'),
      ...(cause instanceof Error ? { description: cause.message } : {}),
    });
  }
}
</script>

<template>
  <div class="flex flex-col gap-6" data-testid="settings.privacy">
    <p class="text-sm" data-testid="settings.privacy.statement">{{ t('settings.privacy.statement') }}</p>

    <SettingRow setting-key="privacy.logLevel" />

    <div class="flex flex-col gap-2">
      <h4 class="font-medium">{{ t('settings.privacy.logsTitle') }}</h4>
      <p v-if="logsPath" class="text-muted-foreground text-xs" data-testid="settings.privacy.logsPath">
        {{ t('settings.privacy.logsPath', { path: logsPath }) }}
      </p>
      <CommonButton
        v-if="shell.platform.isElectron && logsPath"
        variant="outline"
        class="self-start"
        data-testid="settings.privacy.openLogs"
        @click="shell.platform.showItemInFolder(logsPath)"
      >
        <FolderOpen />{{ t('settings.privacy.openLogs') }}
      </CommonButton>
    </div>

    <div class="flex flex-col gap-2">
      <h4 class="font-medium">{{ t('settings.privacy.diagnosticsTitle') }}</h4>
      <p class="text-muted-foreground text-xs">{{ t('settings.privacy.diagnosticsHint') }}</p>
      <CommonButton
        variant="outline"
        class="self-start"
        data-testid="settings.privacy.copyDiagnostics"
        @click="copyDiagnostics()"
      >
        <Copy />{{ t('settings.privacy.copyDiagnostics') }}
      </CommonButton>
    </div>

    <div class="flex flex-col gap-2">
      <h4 class="font-medium">{{ t('settings.privacy.secretTitle') }}</h4>
      <p v-if="!info" class="text-muted-foreground text-xs">{{ t('settings.privacy.loading') }}</p>
      <template v-else>
        <p class="text-sm" data-testid="settings.privacy.secretStorage">
          {{ t('settings.privacy.secretBackend', { backend: info.secretStorage.backend }) }}
        </p>
        <CommonAlert
          v-if="!info.secretStorage.available"
          variant="destructive"
          data-testid="settings.privacy.secretStorage.unavailable"
        >
          <TriangleAlert />
          <CommonAlertDescription>{{ t('settings.privacy.secretUnavailable') }}</CommonAlertDescription>
        </CommonAlert>
        <CommonAlert
          v-else-if="info.secretStorage.weak"
          variant="destructive"
          data-testid="settings.privacy.secretStorage.weak"
        >
          <TriangleAlert />
          <CommonAlertDescription>{{ t('settings.privacy.secretWeak') }}</CommonAlertDescription>
        </CommonAlert>
      </template>
    </div>
  </div>
</template>
