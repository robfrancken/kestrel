<script setup lang="ts">
import { CommonLabel, CommonNativeSelect, CommonNativeSelectOption } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import type { ImportWizard } from '#app/applets/database/features/transfer/composables/import-wizard';

// Step 4: which table column each CSV column fills. Columns left on "Skip" are not imported.
const props = defineProps<{ wizard: ImportWizard }>();
const { preview, mapping, targetColumnNames } = props.wizard;
const { t } = useI18n();

const columns = computed(() => preview.value?.columns ?? []);

function set(index: number, value: string): void {
  mapping.value = mapping.value.map((m, i) => (i === index ? value : m));
}
</script>

<template>
  <div class="grid max-h-80 gap-2 overflow-auto" data-testid="transfer.import.mapping">
    <div v-for="(column, i) in columns" :key="i" class="grid grid-cols-2 items-center gap-3">
      <CommonLabel :for="`transfer-import-mapping-${i}`" class="truncate font-mono">{{ column }}</CommonLabel>
      <CommonNativeSelect
        :id="`transfer-import-mapping-${i}`"
        class="w-full"
        :model-value="mapping[i] ?? ''"
        :data-testid="`transfer.import.mapping.${i}`"
        @change="(e: Event) => set(i, (e.target as HTMLSelectElement).value)"
      >
        <CommonNativeSelectOption value="">{{ t('transfer.import.skip') }}</CommonNativeSelectOption>
        <CommonNativeSelectOption v-for="name in targetColumnNames" :key="name" :value="name">{{
          name
        }}</CommonNativeSelectOption>
      </CommonNativeSelect>
    </div>
  </div>
</template>
