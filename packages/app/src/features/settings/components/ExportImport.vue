<script setup lang="ts">
import { Download, Upload } from '@lucide/vue';
import { brand } from '@suite/brand';
import { CommonButton } from '@suite/ui-kit';
import { shallowRef, useTemplateRef } from 'vue';
import { useI18n } from 'vue-i18n';

import type { SettingKey, Settings } from '@suite/contracts';
import { useShell, useShellInternal } from '#app/shell/use-shell';
import {
  changedKeys,
  exportSettings,
  importChanges,
  parseSettingsFile,
  type ImportChange,
} from '../composables/export-import';
import ImportPreviewDialog from './ImportPreviewDialog.vue';

// Settings export and import (WP 2.7 item 5). Export is a download (under Electron the save dialog asks where);
// import reads a chosen file and validates all of it, then previews every value that differs (UI clarity audit item
// 22), and applies them only on Apply. The settings specific to each computer that differ are listed, never applied.
const internal = useShellInternal();
const shell = useShell();
const { t } = useI18n();
const input = useTemplateRef<HTMLInputElement>('input');
const error = shallowRef<string | null>(null);
const pending = shallowRef<{
  file: string;
  settings: Partial<Settings>;
  changes: ImportChange[];
  skipped: SettingKey[];
} | null>(null);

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
  error.value = null;
  const changes = importChanges(internal.settings.settings, result.settings);
  // Only the ones that differ: the rest would have changed nothing anyway.
  const skipped = changedKeys(internal.settings.settings, result.skipped);
  if (changes.length === 0) {
    shell.toasts.show({
      kind: 'info',
      title: t('settings.import.nothing'),
      ...(skipped.length > 0
        ? { description: t('settings.import.skippedCount', { count: skipped.length }, skipped.length) }
        : {}),
    });
    return;
  }
  pending.value = { file: file.name, settings: result.settings, changes, skipped };
}

/** Applies the previewed values, and only those. */
async function apply(): Promise<void> {
  const preview = pending.value;
  pending.value = null;
  if (!preview) return;
  const failed: string[] = [];
  const keys = [...new Set(preview.changes.map((change) => change.key))];
  for (const key of keys) {
    try {
      await internal.settings.set(key, preview.settings[key] as never);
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
    <p class="text-text-2 text-xs">{{ t('settings.import.hint') }}</p>
    <input
      ref="input"
      type="file"
      accept="application/json,.json"
      class="hidden"
      tabindex="-1"
      data-testid="settings.import.file"
      @change="imported($event).catch(() => undefined)"
    />
    <p v-if="error" role="alert" class="text-danger text-xs" data-testid="settings.import.error">
      <span class="font-medium">{{ t('settings.import.error.title') }}</span> {{ error }}
    </p>
    <ImportPreviewDialog
      v-if="pending"
      :file="pending.file"
      :changes="pending.changes"
      :skipped="pending.skipped"
      @apply="apply().catch(() => undefined)"
      @cancel="pending = null"
    />
  </div>
</template>
