<script setup lang="ts">
import { CommonSwitch, CommonInput, CommonLabel } from '@suite/ui-kit';
import { useI18n } from 'vue-i18n';

import type { SqlState } from '#app/applets/database/features/transfer/composables/export-options';

// SQL INSERTs: rows per statement, an optional CREATE TABLE, and the table name to write. Several tables each write
// into their own name, so they get no name field (#80).
withDefaults(defineProps<{ tableName?: boolean }>(), { tableName: true });
const model = defineModel<SqlState>({ required: true });
const { t } = useI18n();

function set<K extends keyof SqlState>(key: K, value: SqlState[K]): void {
  model.value = { ...model.value, [key]: value };
}

function setRows(value: string | number): void {
  const rows = Math.floor(Number(value));
  if (Number.isFinite(rows) && rows >= 1) set('rowsPerInsert', rows);
}
</script>

<template>
  <div class="grid grid-cols-2 gap-3" data-testid="transfer.export.sql">
    <div class="grid gap-1">
      <CommonLabel for="transfer-export-rows">{{ t('transfer.export.sql.rowsPerInsert') }}</CommonLabel>
      <CommonInput
        id="transfer-export-rows"
        size="form"
        type="number"
        min="1"
        :model-value="model.rowsPerInsert"
        data-testid="transfer.export.sql.rowsPerInsert"
        @update:model-value="setRows"
      />
    </div>
    <div v-if="tableName" class="grid gap-1">
      <CommonLabel for="transfer-export-table-name">{{ t('transfer.export.sql.tableName') }}</CommonLabel>
      <CommonInput
        id="transfer-export-table-name"
        size="form"
        :model-value="model.tableName"
        data-testid="transfer.export.sql.tableName"
        @update:model-value="(v) => set('tableName', String(v))"
      />
    </div>
    <div class="col-span-2 flex items-center gap-2">
      <CommonSwitch
        id="transfer-export-create"
        :model-value="model.includeCreate"
        data-testid="transfer.export.sql.includeCreate"
        @update:model-value="(v: boolean) => set('includeCreate', v)"
      />
      <CommonLabel for="transfer-export-create">{{ t('transfer.export.sql.includeCreate') }}</CommonLabel>
    </div>
  </div>
</template>
