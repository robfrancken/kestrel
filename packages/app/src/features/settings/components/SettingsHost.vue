<script setup lang="ts">
import { CommonDialog, CommonDialogContent, CommonDialogDescription, CommonDialogTitle } from '@suite/ui-kit';
import { watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShellInternal } from '#app/shell/use-shell';
import { useSettingsUi } from '../composables/state';
import SettingsView from './SettingsView.vue';

// Settings, until the shell can show it as a page (UI design pass §2, UI-1): a dialog as large as the window. Escape
// closes it.
const ui = useSettingsUi();
const shell = useShellInternal();
const { t } = useI18n();

watch(ui.open, (open) => shell.context.set('focus', open ? 'dialog' : 'other'));
</script>

<template>
  <CommonDialog :open="ui.open.value" @update:open="(open: boolean) => (ui.open.value = open)">
    <CommonDialogContent
      class="flex h-[calc(100vh-2rem)] max-w-[calc(100vw-2rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-[calc(100vw-2rem)]"
      data-testid="settings.dialog"
    >
      <CommonDialogTitle class="sr-only">{{ t('settings.title') }}</CommonDialogTitle>
      <CommonDialogDescription class="sr-only">{{ t('settings.description') }}</CommonDialogDescription>
      <SettingsView />
    </CommonDialogContent>
  </CommonDialog>
</template>
