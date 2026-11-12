<script setup lang="ts">
import { Copy, FolderOpen, TriangleAlert } from '@lucide/vue';
import { CommonAlert, CommonAlertDescription, CommonButton, CommonSettingRow } from '@suite/ui-kit';
import { computed, onMounted, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { useCore, useShell } from '#app/shell/use-shell';
import SettingRow from './controls/SettingRow.vue';

// Privacy and diagnostics (WP 2.7 item 3, APP-7): what the app sends, the log level and folder, diagnostics for bug
// reports (redacted by the core), and the real secret-storage status from `app.info`; a settings row each (UI design
// pass §2).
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

function copyDiagnostics(): void {
  void shell.commands.execute('settings.copyDiagnostics');
}
</script>

<template>
  <div class="flex flex-col" data-testid="settings.privacy">
    <p class="text-text-2 mb-2 text-sm" data-testid="settings.privacy.statement">
      {{ t('settings.privacy.statement') }}
    </p>
    <SettingRow setting-key="privacy.logLevel" />

    <CommonSettingRow :label="t('settings.privacy.logsTitle')" data-testid="settings.privacy.logs">
      <template #default="{ id, describedBy }">
        <CommonButton
          v-if="shell.platform.isElectron && logsPath"
          :id="id"
          variant="outline"
          :aria-describedby="describedBy"
          data-testid="settings.privacy.openLogs"
          @click="shell.platform.showItemInFolder(logsPath)"
        >
          <FolderOpen />{{ t('settings.privacy.openLogs') }}
        </CommonButton>
      </template>
      <template v-if="logsPath" #message>
        <p class="text-text-2 text-xs break-all" data-testid="settings.privacy.logsPath">
          {{ t('settings.privacy.logsPath', { path: logsPath }) }}
        </p>
      </template>
    </CommonSettingRow>

    <CommonSettingRow
      :label="t('settings.privacy.diagnosticsTitle')"
      :help="t('settings.privacy.diagnosticsHint')"
    >
      <template #default="{ id, describedBy }">
        <CommonButton
          :id="id"
          variant="outline"
          :aria-describedby="describedBy"
          data-testid="settings.privacy.copyDiagnostics"
          @click="copyDiagnostics()"
        >
          <Copy />{{ t('settings.privacy.copyDiagnostics') }}
        </CommonButton>
      </template>
    </CommonSettingRow>

    <CommonSettingRow
      :label="t('settings.privacy.secretTitle')"
      :help="info ? undefined : t('settings.privacy.loading')"
      stacked
    >
      <template v-if="info" #default>
        <p class="text-text text-sm" data-testid="settings.privacy.secretStorage">
          {{ t('settings.privacy.secretBackend', { backend: info.secretStorage.backend }) }}
        </p>
      </template>
      <template v-if="info && !info.secretStorage.available" #message>
        <CommonAlert
          class="bg-danger-soft text-danger border-transparent"
          data-testid="settings.privacy.secretStorage.unavailable"
        >
          <TriangleAlert />
          <CommonAlertDescription class="text-danger">{{
            t('settings.privacy.secretUnavailable')
          }}</CommonAlertDescription>
        </CommonAlert>
      </template>
      <template v-else-if="info?.secretStorage.weak" #message>
        <CommonAlert
          class="bg-danger-soft text-danger border-transparent"
          data-testid="settings.privacy.secretStorage.weak"
        >
          <TriangleAlert />
          <CommonAlertDescription class="text-danger">{{
            t('settings.privacy.secretWeak')
          }}</CommonAlertDescription>
        </CommonAlert>
      </template>
    </CommonSettingRow>
  </div>
</template>
