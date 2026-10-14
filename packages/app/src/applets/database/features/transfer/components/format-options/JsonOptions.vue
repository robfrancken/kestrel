<script setup lang="ts">
import { CommonCheckbox, CommonLabel } from '@suite/ui-kit';
import { useI18n } from 'vue-i18n';

import type { JsonState } from '#app/applets/database/features/transfer/composables/export-options';

// JSON: one array, optionally pretty-printed.
const model = defineModel<JsonState>({ required: true });
const { t } = useI18n();
</script>

<template>
  <div class="flex items-center gap-2">
    <CommonCheckbox
      id="transfer-export-pretty"
      :model-value="model.pretty"
      data-testid="transfer.export.json.pretty"
      @update:model-value="(v) => (model = { pretty: v === true })"
    />
    <CommonLabel for="transfer-export-pretty">{{ t('transfer.export.json.pretty') }}</CommonLabel>
  </div>
</template>
