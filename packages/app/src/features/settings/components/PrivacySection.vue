<script setup lang="ts">
import { ChevronRight, Copy, FolderOpen, ShieldCheck, TriangleAlert } from '@lucide/vue';
import {
  CommonAlert,
  CommonAlertDescription,
  CommonButton,
  CommonCard,
  CommonSettingRow,
} from '@suite/ui-kit';
import { computed, onMounted, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { useCore, useShell } from '#app/shell/use-shell';
import GroupHeading from './GroupHeading.vue';
import SettingRow from './controls/SettingRow.vue';

// Privacy and diagnostics (WP 2.7 item 3, APP-7): what the app sends, the log level and folder, diagnostics for bug
// reports (redacted by the core), and the real secret-storage status from `app.info`; a settings row each (UI design
// pass §2). Settings v2 (board SetPrivacy): a green card says it sends nothing about you, with the way to Network;
// then Logs, Reporting a problem and Secret storage as cards, with no icon on rows or headings.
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

function showNetwork(): void {
  void shell.commands.execute('settings.open', { section: 'network' }).catch(() => undefined);
}
</script>

<template>
  <div class="flex flex-col gap-4" data-testid="settings.privacy">
    <CommonCard
      class="bg-success-soft dark:bg-success-soft flex-row items-center gap-3.5 p-4"
      data-testid="settings.privacy.statement"
    >
      <!-- An icon in its colour beside the promise, no tile (calm-UI pass). -->
      <div class="min-w-0 flex-1" :title="t('settings.privacy.statement')">
        <p class="text-text m-0 flex items-center gap-2 font-semibold">
          <ShieldCheck class="text-success size-4 shrink-0" aria-hidden="true" />{{
            t('settings.privacy.heroTitle')
          }}
        </p>
        <p class="text-text-2 m-0 ps-6 text-xs">{{ t('settings.privacy.heroHint') }}</p>
      </div>
      <CommonButton variant="ghost" data-testid="settings.privacy.network" @click="showNetwork">
        {{ t('settings.privacy.network') }}<ChevronRight aria-hidden="true" />
      </CommonButton>
    </CommonCard>

    <CommonCard class="gap-0 px-4 py-1">
      <GroupHeading :text="t('settings.privacy.logsGroup')" />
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
    </CommonCard>

    <CommonCard class="gap-0 px-4 py-1">
      <GroupHeading :text="t('settings.privacy.reportGroup')" />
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
    </CommonCard>

    <CommonCard class="gap-0 px-4 py-1">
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
    </CommonCard>
  </div>
</template>
