<script setup lang="ts">
import {
  CommonBadge,
  CommonCard,
  CommonLabel,
  CommonNativeSelect,
  CommonNativeSelectOption,
  CommonStatTile,
} from '@suite/ui-kit';
import { ArrowRight, Check, Columns3, FileText, MinusCircle } from '@lucide/vue';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import {
  matchColumns,
  type ImportWizard,
} from '#app/applets/database/features/transfer/composables/import-wizard';

// Step 4: which table column each CSV column fills. Columns left on "Skip" are not imported. UI-27 (board NebImport):
// three stat tiles (rows to import, columns matched, columns left out), then the mapping as a card: each file column, an
// arrow, its picker and a badge saying how it was matched (by name, by the user, or left out).
const props = defineProps<{ wizard: ImportWizard }>();
const { preview, mapping, targetColumnNames, targetKind, existingName } = props.wizard;
const { t, locale } = useI18n();

const columns = computed(() => preview.value?.columns ?? []);
/** What matching by name would pick, to tell a match by name from the user's own choice. */
const byName = computed(() => matchColumns(columns.value, targetColumnNames.value));
const how = (i: number): 'byName' | 'chosen' | 'leftOut' => {
  const chosen = mapping.value[i] ?? '';
  if (chosen === '') return 'leftOut';
  return chosen === byName.value[i] ? 'byName' : 'chosen';
};
const TONE = { byName: 'success', chosen: 'info', leftOut: 'neutral' } as const;

const mapped = computed(() => mapping.value.filter((m) => m !== '').length);
const rows = computed(() => {
  const count = preview.value?.rowEstimate ?? preview.value?.sample.length ?? 0;
  return count.toLocaleString(locale.value);
});
const table = computed(() =>
  targetKind.value === 'existing'
    ? t('transfer.import.page.mapping.inTable', { table: existingName.value })
    : t('transfer.import.page.mapping.inTableNew'),
);

function set(index: number, value: string): void {
  mapping.value = mapping.value.map((m, i) => (i === index ? value : m));
}
</script>

<template>
  <div class="grid gap-4" data-testid="transfer.import.mapping">
    <div class="grid grid-cols-3 gap-3">
      <CommonStatTile
        :value="rows"
        :label="t('transfer.import.page.mapping.rows')"
        tone="success"
        data-testid="transfer.import.stat.rows"
      >
        <template #icon><Check aria-hidden="true" /></template>
      </CommonStatTile>
      <CommonStatTile
        :value="t('transfer.import.page.mapping.matchedValue', { file: columns.length, table: mapped })"
        :label="t('transfer.import.page.mapping.matched')"
        applet="database"
        data-testid="transfer.import.stat.matched"
      >
        <template #icon><Columns3 aria-hidden="true" /></template>
      </CommonStatTile>
      <CommonStatTile
        :value="columns.length - mapped"
        :label="t('transfer.import.page.mapping.leftOutColumns')"
        :tone="columns.length - mapped > 0 ? 'warning' : 'neutral'"
        data-testid="transfer.import.stat.leftOut"
      >
        <template #icon><MinusCircle aria-hidden="true" /></template>
      </CommonStatTile>
    </div>
    <CommonCard class="gap-0 px-1.5 py-3">
      <div
        class="text-text-3 grid grid-cols-[1fr_auto_1fr_7.5rem] gap-3 px-3 pb-2 text-xs"
        aria-hidden="true"
      >
        <span>{{ t('transfer.import.page.mapping.inFile') }}</span>
        <span class="w-4" />
        <span translate="no">{{ table }}</span>
        <span />
      </div>
      <div class="max-h-96 overflow-auto">
        <div
          v-for="(column, i) in columns"
          :key="i"
          class="border-line-faint grid grid-cols-[1fr_auto_1fr_7.5rem] items-center gap-3 border-t px-3 py-2"
        >
          <CommonLabel
            :for="`transfer-import-mapping-${i}`"
            class="flex min-w-0 items-center gap-2 font-normal"
          >
            <FileText class="text-text-3 size-3.5 shrink-0" aria-hidden="true" />
            <span class="truncate" translate="no">{{ column }}</span>
          </CommonLabel>
          <ArrowRight class="text-text-3 size-3.5" aria-hidden="true" />
          <CommonNativeSelect
            :id="`transfer-import-mapping-${i}`"
            class="w-full font-mono"
            :model-value="mapping[i] ?? ''"
            :data-testid="`transfer.import.mapping.${i}`"
            @change="(e: Event) => set(i, (e.target as HTMLSelectElement).value)"
          >
            <CommonNativeSelectOption value="">{{ t('transfer.import.skip') }}</CommonNativeSelectOption>
            <CommonNativeSelectOption v-for="name in targetColumnNames" :key="name" :value="name">{{
              name
            }}</CommonNativeSelectOption>
          </CommonNativeSelect>
          <span class="flex justify-end">
            <CommonBadge :tone="TONE[how(i)]" :data-testid="`transfer.import.mapping.${i}.how`">{{
              t(`transfer.import.page.mapping.${how(i)}`)
            }}</CommonBadge>
          </span>
        </div>
      </div>
    </CommonCard>
  </div>
</template>
