<script setup lang="ts">
import { CopyPlus, FileUp, FolderOpen } from '@lucide/vue';
import { CommonButton } from '@suite/ui-kit';
import { useI18n } from 'vue-i18n';

import type { ThemeActions } from '../composables/theme-actions';

// The custom-theme actions under the theme cards (theming design §5).
defineProps<{ actions: ThemeActions }>();
const { t } = useI18n();
</script>

<template>
  <div class="flex flex-wrap gap-2">
    <CommonButton
      variant="outline"
      size="sm"
      data-testid="settings.themes.import"
      @click="actions.importTheme()"
    >
      <FileUp />{{ t('settings.themes.import.button') }}
    </CommonButton>
    <CommonButton
      variant="outline"
      size="sm"
      data-testid="settings.themes.newFromCurrent"
      @click="actions.newFromCurrent()"
    >
      <CopyPlus />{{ t('settings.themes.newFromCurrent.button') }}
    </CommonButton>
    <CommonButton
      variant="outline"
      size="sm"
      data-testid="settings.themes.openFolder"
      @click="actions.openFolder()"
    >
      <FolderOpen />{{ t('settings.themes.openFolder.button') }}
    </CommonButton>
  </div>
</template>
