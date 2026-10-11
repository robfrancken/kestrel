<script setup lang="ts">
import { Download, Upload } from '@lucide/vue';
import { brand } from '@suite/brand';
import { CommonButton } from '@suite/ui-kit';
import { shallowRef, useTemplateRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShell, useShellInternal } from '../../../shell/use-shell';
import { changedKeys, exportSettings, parseSettingsFile } from '../composables/export-import';

// Settings export and import (WP 2.7 item 5). Export is a download (under Electron the save dialog asks where);
// import reads a chosen file, validates all of it, and only then applies the values that differ.
const internal = useShellInternal();
const shell = useShell();
const { t } = useI18n();
const input = useTemplateRef<HTMLInputElement>('input');
const error = shallowRef<string | null>(null);

function download(): void {
  const blob = new Blob([exportSettings(internal.settings.settings)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${brand.executableName}-${t('settings.export.fileName')}`;
  link.click();
  URL.revokeObjectURL(url);
}

async function imported(event: Event): Promise<void> {
  const target = event.target as HTMLInputElement;
  const file = target.files?.[0];
  if (!file) return;
  const result = parseSettingsFile(await file.text());
  target.value = '';
  if (!result.ok) {
    error.value = t(`settings.import.error.${result.reason.code}`, {
      detail: 'detail' in result.reason ? result.reason.detail : '',
    });
    return;
  }
  const failed: string[] = [];
  const keys = changedKeys(internal.settings.settings, result.settings);
  for (const key of keys) {
    try {
      await internal.settings.set(key, result.settings[key] as never);
    } catch {
      failed.push(key);
    }
  }
  if (failed.length > 0) {
    error.value = t('settings.import.error.apply', { detail: failed.join(', ') });
    return;
  }
  error.value = null;
  shell.toasts.show({
    kind: 'success',
    title: t('settings.import.done'),
    description: t('settings.import.doneCount', { count: keys.length }),
  });
}
</script>

<template>
  <div class="flex flex-col gap-2">
    <CommonButton variant="outline" data-testid="settings.export" @click="download()">
      <Download />{{ t('settings.export.button') }}
    </CommonButton>
    <CommonButton variant="outline" data-testid="settings.import" @click="input?.click()">
      <Upload />{{ t('settings.import.button') }}
    </CommonButton>
    <input
      ref="input"
      type="file"
      accept="application/json,.json"
      class="hidden"
      tabindex="-1"
      data-testid="settings.import.file"
      @change="imported($event).catch(() => undefined)"
    />
    <p v-if="error" role="alert" class="text-destructive text-xs" data-testid="settings.import.error">
      <span class="font-medium">{{ t('settings.import.error.title') }}</span> {{ error }}
    </p>
  </div>
</template>
