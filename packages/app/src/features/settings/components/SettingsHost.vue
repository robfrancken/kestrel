<script setup lang="ts">
import { CommonDialog, CommonDialogContent, CommonDialogDescription, CommonDialogTitle } from '@suite/ui-kit';
import { watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShellInternal } from '../../../shell/use-shell';
import { useSettingsUi } from '../composables/state';
import SettingsView from './SettingsView.vue';

// The settings window: a large dialog (WP 2.7 item 1). Escape closes it.
const ui = useSettingsUi();
const shell = useShellInternal();
const { t } = useI18n();

watch(ui.open, (open) => shell.context.set('focus', open ? 'dialog' : 'other'));
</script>

<template>
  <CommonDialog :open="ui.open.value" @update:open="(open: boolean) => (ui.open.value = open)">
    <CommonDialogContent
      class="flex h-[min(80vh,720px)] flex-col gap-0 p-0 sm:max-w-4xl"
      data-testid="settings.dialog"
    >
      <CommonDialogTitle class="sr-only">{{ t('settings.title') }}</CommonDialogTitle>
      <CommonDialogDescription class="sr-only">{{ t('settings.description') }}</CommonDialogDescription>
      <SettingsView />
    </CommonDialogContent>
  </CommonDialog>
</template>
