<script setup lang="ts">
import { CommonLabel } from '@suite/ui-kit';
import { useI18n } from 'vue-i18n';

import type { ImportWizard } from '#app/applets/database/features/transfer/composables/import-wizard';
import PathInput from '../PathInput.vue';

// Step 1: the CSV file.
const props = defineProps<{ wizard: ImportWizard }>();
const { filePath } = props.wizard;
const { t } = useI18n();
const FILTERS = [{ name: 'CSV', extensions: ['csv', 'tsv', 'txt'] }];
</script>

<template>
  <div class="grid gap-1" data-testid="transfer.import.fileStep">
    <CommonLabel for="transfer-import-file">{{ t('transfer.import.file') }}</CommonLabel>
    <PathInput
      id="transfer-import-file"
      v-model="filePath"
      test-id="transfer.import.file"
      mode="open"
      :title="t('transfer.import.title')"
      :filters="FILTERS"
    />
  </div>
</template>
