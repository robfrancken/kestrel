<script setup lang="ts">
import {
  CommonCheckbox,
  CommonInput,
  CommonLabel,
  CommonNativeSelect,
  CommonNativeSelectOption,
} from '@suite/ui-kit';
import { computed, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import type {
  ImportChoices,
  ImportWizard,
} from '#app/applets/database/features/transfer/composables/import-wizard';

// Step 5: batch size, transaction, what to do with a bad row, and how empty and NULL values read.
const props = defineProps<{
  wizard: ImportWizard;
  /** The engine's name when it has no savepoints (Amazon Redshift): bad rows can't be skipped in one transaction. */
  noSavepoints?: string | null;
  /** False on an engine without transactions (WP 5.5: ClickHouse): the import runs without one, and none is offered. */
  transactions?: boolean;
}>();
const { choices } = props.wizard;
const { t } = useI18n();

function set<K extends keyof ImportChoices>(key: K, value: ImportChoices[K]): void {
  choices.value = { ...choices.value, [key]: value };
}

function setBatch(value: string | number): void {
  const rows = Math.floor(Number(value));
  if (Number.isFinite(rows) && rows >= 1) set('batchRows', rows);
}

const onError = computed({
  get: () => choices.value.onError,
  set: (v: string) => set('onError', v === 'skip' ? 'skip' : 'abort'),
});

// Skipping a bad row inside a transaction takes a savepoint (WP 5.6 plan §2.6): without one, the core refuses the
// combination, so the transaction goes off while bad rows are skipped.
const transactionBlocked = computed(() => props.noSavepoints != null && choices.value.onError === 'skip');
const noTransactions = computed(() => props.transactions === false);
watch(
  () => transactionBlocked.value || noTransactions.value,
  (blocked) => {
    if (blocked && choices.value.useTransaction) set('useTransaction', false);
  },
  { immediate: true },
);
</script>

<template>
  <div class="grid grid-cols-2 gap-3" data-testid="transfer.import.options">
    <div class="grid gap-1">
      <CommonLabel for="transfer-import-batch">{{ t('transfer.import.batchRows') }}</CommonLabel>
      <CommonInput
        id="transfer-import-batch"
        size="form"
        type="number"
        min="1"
        :model-value="choices.batchRows"
        data-testid="transfer.import.batchRows"
        @update:model-value="setBatch"
      />
    </div>
    <div class="grid gap-1">
      <CommonLabel for="transfer-import-on-error">{{ t('transfer.import.onError') }}</CommonLabel>
      <CommonNativeSelect
        id="transfer-import-on-error"
        v-model="onError"
        size="form"
        class="w-full"
        data-testid="transfer.import.onError"
      >
        <CommonNativeSelectOption value="abort">{{
          choices.useTransaction && !noTransactions
            ? t('transfer.import.abort')
            : t('transfer.import.abortKeep')
        }}</CommonNativeSelectOption>
        <CommonNativeSelectOption value="skip">{{ t('transfer.import.skipRows') }}</CommonNativeSelectOption>
      </CommonNativeSelect>
    </div>
    <div class="col-span-2 grid gap-1">
      <CommonLabel for="transfer-import-null">{{ t('transfer.import.nullText') }}</CommonLabel>
      <CommonInput
        id="transfer-import-null"
        size="form"
        :model-value="choices.nullText"
        :placeholder="t('transfer.import.nullPlaceholder')"
        data-testid="transfer.import.nullText"
        @update:model-value="(v) => set('nullText', String(v))"
      />
    </div>
    <div v-if="!noTransactions" class="flex items-center gap-2">
      <CommonCheckbox
        id="transfer-import-transaction"
        :model-value="choices.useTransaction"
        :disabled="transactionBlocked"
        :aria-describedby="transactionBlocked ? 'transfer-import-no-savepoints' : undefined"
        data-testid="transfer.import.transaction"
        @update:model-value="(v) => set('useTransaction', v === true)"
      />
      <CommonLabel for="transfer-import-transaction">{{ t('transfer.import.transaction') }}</CommonLabel>
    </div>
    <div class="flex items-center gap-2">
      <CommonCheckbox
        id="transfer-import-empty"
        :model-value="choices.emptyAsNull"
        data-testid="transfer.import.emptyAsNull"
        @update:model-value="(v) => set('emptyAsNull', v === true)"
      />
      <CommonLabel for="transfer-import-empty">{{ t('transfer.import.emptyAsNull') }}</CommonLabel>
    </div>
    <div class="flex items-center gap-2">
      <CommonCheckbox
        id="transfer-import-trim"
        :model-value="choices.trim"
        data-testid="transfer.import.trim"
        @update:model-value="(v) => set('trim', v === true)"
      />
      <CommonLabel for="transfer-import-trim">{{ t('transfer.import.trim') }}</CommonLabel>
    </div>
    <p v-if="choices.onError === 'skip'" class="col-span-2 text-xs text-muted-foreground">
      {{ t('transfer.import.skipNote') }}
    </p>
    <p
      v-if="transactionBlocked"
      id="transfer-import-no-savepoints"
      class="col-span-2 text-xs text-muted-foreground"
      data-testid="transfer.import.noSavepoints"
    >
      {{ t('transfer.import.noSavepoints', { engine: noSavepoints }) }}
    </p>
  </div>
</template>
