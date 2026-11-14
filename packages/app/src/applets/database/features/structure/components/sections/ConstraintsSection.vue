<script setup lang="ts">
import type { TableStructure } from '@suite/contracts';
import {
  CommonButton,
  CommonInput,
  CommonTable,
  CommonTableBody,
  CommonTableCell,
  CommonTableHead,
  CommonTableHeader,
  CommonTableRow,
} from '@suite/ui-kit';
import { Plus, Trash2, Undo2, X } from '@lucide/vue';
import { computed } from 'vue';

import { useT } from '#app/applets/database/features/structure/composables/context';
import type { CheckDraft, UniqueDraft } from '#app/applets/database/features/structure/composables/diff';
import type { StagedEditor } from '#app/applets/database/features/structure/stores/staged';
import PickSelect, { type PickOption } from '../PickSelect.vue';
import ChangeMarker from './ChangeMarker.vue';

// Constraints (WP 2.4 items 1–2): check and unique constraints. A changed one is dropped and added again.
const props = defineProps<{ structure: TableStructure; editor: StagedEditor | null }>();
const t = useT();

const columnNames = computed(
  () =>
    props.editor?.draft.columns.filter((c) => !c.dropped && c.name.trim()).map((c) => c.name.trim()) ?? [],
);
const rowId = (item: { original: string | null; key: string }): string => item.original ?? item.key;
const choices = (current: string): PickOption[] => [
  ...(columnNames.value.includes(current)
    ? []
    : [{ value: current, label: current || t('structure.foreignKeys.chooseColumn') }]),
  ...columnNames.value.map((name) => ({ value: name, label: name })),
];
const checkState = (check: CheckDraft) => props.editor?.stateOf('check', check.key) ?? 'unchanged';
const uniqueState = (unique: UniqueDraft) => props.editor?.stateOf('unique', unique.key) ?? 'unchanged';
const tint = (state: string) => ({
  'bg-[var(--grid-inserted)]': state === 'added',
  'bg-[var(--grid-dirty)]': state === 'changed',
  'bg-[var(--grid-deleted)] line-through': state === 'dropped',
});

function removeCheck(check: CheckDraft): void {
  if (!props.editor) return;
  if (check.original === null) props.editor.undo(`check:${check.key}`);
  else check.dropped = !check.dropped;
}

function removeUnique(unique: UniqueDraft): void {
  if (!props.editor) return;
  if (unique.original === null) props.editor.undo(`unique:${unique.key}`);
  else unique.dropped = !unique.dropped;
}
</script>

<template>
  <div class="flex flex-col gap-4" data-testid="structure.constraints">
    <section>
      <h3 class="mb-1 px-2 text-text-3 text-caption font-semibold tracking-[0.06em] uppercase">
        {{ t('structure.constraints.checks') }}
      </h3>
      <template v-if="!editor">
        <p v-if="structure.checks.length === 0" class="text-muted-foreground px-2 text-sm">
          {{ t('structure.constraints.noChecks') }}
        </p>
        <CommonTable v-else>
          <CommonTableHeader>
            <CommonTableRow>
              <CommonTableHead>{{ t('structure.constraints.name') }}</CommonTableHead>
              <CommonTableHead>{{ t('structure.constraints.expression') }}</CommonTableHead>
            </CommonTableRow>
          </CommonTableHeader>
          <CommonTableBody>
            <CommonTableRow
              v-for="check in structure.checks"
              :key="check.name"
              :data-testid="`structure.check.${check.name}`"
            >
              <CommonTableCell class="font-mono">{{ check.name }}</CommonTableCell>
              <CommonTableCell class="font-mono">{{ check.expression }}</CommonTableCell>
            </CommonTableRow>
          </CommonTableBody>
        </CommonTable>
      </template>
      <template v-else>
        <CommonTable>
          <CommonTableBody>
            <CommonTableRow
              v-for="check in editor.draft.checks"
              :key="check.key"
              :data-testid="`structure.check.${rowId(check)}`"
              :data-change="checkState(check)"
              :class="tint(checkState(check))"
            >
              <CommonTableCell class="w-16">
                <ChangeMarker
                  :state="checkState(check)"
                  :test-id="`structure.check.${rowId(check)}.marker`"
                />
              </CommonTableCell>
              <CommonTableCell>
                <CommonInput
                  v-model="check.name"
                  class="h-7 min-w-32 font-mono text-xs"
                  :placeholder="t('structure.indexes.autoName')"
                  :aria-label="t('structure.constraints.name')"
                  :data-testid="`structure.check.${rowId(check)}.name`"
                />
              </CommonTableCell>
              <CommonTableCell class="w-full">
                <CommonInput
                  v-model="check.expression"
                  class="h-7 font-mono text-xs"
                  :aria-label="t('structure.constraints.expression')"
                  :data-testid="`structure.check.${rowId(check)}.expression`"
                />
              </CommonTableCell>
              <CommonTableCell class="w-8">
                <CommonButton
                  size="icon-xs"
                  variant="ghost"
                  :aria-label="
                    check.dropped ? t('structure.constraints.restore') : t('structure.constraints.drop')
                  "
                  :title="
                    check.dropped ? t('structure.constraints.restore') : t('structure.constraints.drop')
                  "
                  :data-testid="`structure.check.${rowId(check)}.drop`"
                  @click="removeCheck(check)"
                >
                  <Undo2 v-if="check.dropped" class="size-3.5" />
                  <Trash2 v-else class="size-3.5" />
                </CommonButton>
              </CommonTableCell>
            </CommonTableRow>
          </CommonTableBody>
        </CommonTable>
        <CommonButton
          size="sm"
          variant="outline"
          class="mt-1"
          data-testid="structure.constraints.addCheck"
          @click="editor.addCheck()"
        >
          <Plus class="size-3.5" /> {{ t('structure.constraints.addCheck') }}
        </CommonButton>
      </template>
    </section>

    <section>
      <h3 class="mb-1 px-2 text-text-3 text-caption font-semibold tracking-[0.06em] uppercase">
        {{ t('structure.constraints.uniques') }}
      </h3>
      <template v-if="!editor">
        <p v-if="structure.uniques.length === 0" class="text-muted-foreground px-2 text-sm">
          {{ t('structure.constraints.noUniques') }}
        </p>
        <CommonTable v-else>
          <CommonTableHeader>
            <CommonTableRow>
              <CommonTableHead>{{ t('structure.constraints.name') }}</CommonTableHead>
              <CommonTableHead>{{ t('structure.constraints.columns') }}</CommonTableHead>
            </CommonTableRow>
          </CommonTableHeader>
          <CommonTableBody>
            <CommonTableRow
              v-for="unique in structure.uniques"
              :key="unique.name"
              :data-testid="`structure.unique.${unique.name}`"
            >
              <CommonTableCell class="font-mono">{{ unique.name }}</CommonTableCell>
              <CommonTableCell class="font-mono">{{ unique.columns.join(', ') }}</CommonTableCell>
            </CommonTableRow>
          </CommonTableBody>
        </CommonTable>
      </template>
      <template v-else>
        <CommonTable>
          <CommonTableBody>
            <CommonTableRow
              v-for="unique in editor.draft.uniques"
              :key="unique.key"
              :data-testid="`structure.unique.${rowId(unique)}`"
              :data-change="uniqueState(unique)"
              :class="tint(uniqueState(unique))"
            >
              <CommonTableCell class="w-16">
                <ChangeMarker
                  :state="uniqueState(unique)"
                  :test-id="`structure.unique.${rowId(unique)}.marker`"
                />
              </CommonTableCell>
              <CommonTableCell>
                <CommonInput
                  v-model="unique.name"
                  class="h-7 min-w-32 font-mono text-xs"
                  :placeholder="t('structure.indexes.autoName')"
                  :aria-label="t('structure.constraints.name')"
                  :data-testid="`structure.unique.${rowId(unique)}.name`"
                />
              </CommonTableCell>
              <CommonTableCell class="w-full">
                <div class="flex flex-wrap items-center gap-1">
                  <div v-for="(_, j) in unique.columns" :key="j" class="flex items-center">
                    <PickSelect
                      :model-value="unique.columns[j] ?? ''"
                      :options="choices(unique.columns[j] ?? '')"
                      :label="t('structure.indexes.column', { n: j + 1 })"
                      :test-id="`structure.unique.${rowId(unique)}.col.${j}`"
                      @update:model-value="(v) => (unique.columns[j] = v)"
                    />
                    <CommonButton
                      v-if="unique.columns.length > 1"
                      size="icon-xs"
                      variant="ghost"
                      :aria-label="t('structure.constraints.removeColumn')"
                      :title="t('structure.constraints.removeColumn')"
                      :data-testid="`structure.unique.${rowId(unique)}.col.${j}.remove`"
                      @click="unique.columns.splice(j, 1)"
                      ><X class="size-3.5"
                    /></CommonButton>
                  </div>
                  <CommonButton
                    size="icon-xs"
                    variant="ghost"
                    :aria-label="t('structure.constraints.addColumn')"
                    :title="t('structure.constraints.addColumn')"
                    :data-testid="`structure.unique.${rowId(unique)}.col.add`"
                    @click="unique.columns.push('')"
                    ><Plus class="size-3.5"
                  /></CommonButton>
                </div>
              </CommonTableCell>
              <CommonTableCell class="w-8">
                <CommonButton
                  size="icon-xs"
                  variant="ghost"
                  :aria-label="
                    unique.dropped ? t('structure.constraints.restore') : t('structure.constraints.drop')
                  "
                  :title="
                    unique.dropped ? t('structure.constraints.restore') : t('structure.constraints.drop')
                  "
                  :data-testid="`structure.unique.${rowId(unique)}.drop`"
                  @click="removeUnique(unique)"
                >
                  <Undo2 v-if="unique.dropped" class="size-3.5" />
                  <Trash2 v-else class="size-3.5" />
                </CommonButton>
              </CommonTableCell>
            </CommonTableRow>
          </CommonTableBody>
        </CommonTable>
        <CommonButton
          size="sm"
          variant="outline"
          class="mt-1"
          data-testid="structure.constraints.addUnique"
          @click="editor.addUnique()"
        >
          <Plus class="size-3.5" /> {{ t('structure.constraints.addUnique') }}
        </CommonButton>
      </template>
    </section>
  </div>
</template>
