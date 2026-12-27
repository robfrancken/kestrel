<script setup lang="ts">
import {
  CommonCheckbox,
  CommonInput,
  CommonLabel,
  CommonNativeSelect,
  CommonNativeSelectOption,
  CommonRadioGroup,
  CommonRadioGroupItem,
} from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import type {
  ImportWizard,
  NewColumn,
} from '#app/applets/database/features/transfer/composables/import-wizard';

// Step 3: an existing table, or a new one whose inferred definition the user can edit before anything is created.
const props = defineProps<{ wizard: ImportWizard }>();
const { targetKind, tables, existingName, newName, newColumns } = props.wizard;
const { t } = useI18n();

const kind = computed({
  get: () => targetKind.value,
  set: (v: string) => {
    targetKind.value = v === 'existing' ? 'existing' : 'new';
  },
});

function setColumn(index: number, patch: Partial<NewColumn>): void {
  newColumns.value = newColumns.value.map((c, i) => (i === index ? { ...c, ...patch } : c));
}
</script>

<template>
  <div class="grid gap-3" data-testid="transfer.import.target">
    <CommonRadioGroup v-model="kind" class="flex gap-4">
      <div class="flex items-center gap-2">
        <CommonRadioGroupItem
          id="transfer-import-target-new"
          value="new"
          data-testid="transfer.import.target.new"
        />
        <CommonLabel for="transfer-import-target-new">{{ t('transfer.import.targetNew') }}</CommonLabel>
      </div>
      <div class="flex items-center gap-2">
        <CommonRadioGroupItem
          id="transfer-import-target-existing"
          value="existing"
          :disabled="tables.length === 0"
          :aria-describedby="tables.length === 0 ? 'transfer-import-no-tables' : undefined"
          data-testid="transfer.import.target.existing"
        />
        <CommonLabel for="transfer-import-target-existing">{{
          t('transfer.import.targetExisting')
        }}</CommonLabel>
      </div>
    </CommonRadioGroup>
    <!-- UI clarity: why "Existing table" is disabled. -->
    <p
      v-if="tables.length === 0"
      id="transfer-import-no-tables"
      class="text-xs text-muted-foreground"
      data-testid="transfer.import.target.existing.reason"
    >
      {{ t('transfer.import.noTables') }}
    </p>
    <div v-if="kind === 'existing'" class="grid gap-1">
      <CommonLabel for="transfer-import-table">{{ t('transfer.import.table') }}</CommonLabel>
      <CommonNativeSelect
        id="transfer-import-table"
        v-model="existingName"
        size="form"
        class="w-full"
        data-testid="transfer.import.target.table"
      >
        <CommonNativeSelectOption v-for="ref in tables" :key="ref.name" :value="ref.name">{{
          ref.schema ? `${ref.schema}.${ref.name}` : ref.name
        }}</CommonNativeSelectOption>
      </CommonNativeSelect>
    </div>
    <template v-else>
      <div class="grid gap-1">
        <CommonLabel for="transfer-import-new-name">{{ t('transfer.import.newName') }}</CommonLabel>
        <CommonInput
          id="transfer-import-new-name"
          v-model="newName"
          size="form"
          data-testid="transfer.import.new.name"
        />
      </div>
      <div
        class="grid max-h-64 gap-1.5 overflow-auto"
        role="table"
        :aria-label="t('transfer.import.columns')"
      >
        <div class="grid grid-cols-[1fr_1fr_auto] gap-2 text-xs text-muted-foreground" role="row">
          <span role="columnheader">{{ t('transfer.import.columnName') }}</span>
          <span role="columnheader">{{ t('transfer.import.columnType') }}</span>
          <span role="columnheader">{{ t('transfer.import.columnNullable') }}</span>
        </div>
        <div
          v-for="(column, i) in newColumns"
          :key="i"
          class="grid grid-cols-[1fr_1fr_auto] items-center gap-2"
          role="row"
        >
          <CommonInput
            size="form"
            :model-value="column.name"
            :aria-label="t('transfer.import.columnName')"
            :data-testid="`transfer.import.new.column.${i}.name`"
            @update:model-value="(v) => setColumn(i, { name: String(v) })"
          />
          <CommonInput
            size="form"
            class="font-mono"
            :model-value="column.dataType"
            :aria-label="t('transfer.import.columnType')"
            :data-testid="`transfer.import.new.column.${i}.type`"
            @update:model-value="(v) => setColumn(i, { dataType: String(v) })"
          />
          <CommonCheckbox
            class="mx-auto"
            :model-value="column.nullable"
            :aria-label="t('transfer.import.columnNullable')"
            :data-testid="`transfer.import.new.column.${i}.nullable`"
            @update:model-value="(v) => setColumn(i, { nullable: v === true })"
          />
        </div>
      </div>
    </template>
  </div>
</template>
