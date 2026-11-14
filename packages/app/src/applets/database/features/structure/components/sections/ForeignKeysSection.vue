<script setup lang="ts">
import type { FkAction, ForeignKeyDef, TableStructure } from '@suite/contracts';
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
import { ArrowRight, Plus, Trash2, Undo2, X } from '@lucide/vue';
import { computed, onMounted, shallowRef, triggerRef, watch } from 'vue';

import { useFeature, useT } from '#app/applets/database/features/structure/composables/context';
import type { ForeignKeyDraft } from '#app/applets/database/features/structure/composables/diff';
import type { StagedEditor } from '#app/applets/database/features/structure/stores/staged';
import { plain } from '#app/applets/database/features/structure/types';
import PickSelect, { type PickOption } from '../PickSelect.vue';
import ChangeMarker from './ChangeMarker.vue';

// Foreign keys (WP 2.4 items 1–2): columns, the referenced table and columns (picked from the schema), on update and
// on delete; plus the keys of other tables that point here. A changed key is dropped and added again.
const props = defineProps<{ structure: TableStructure; editor: StagedEditor | null }>();
const feature = useFeature();
const t = useT();
const ACTIONS: FkAction[] = ['noAction', 'restrict', 'cascade', 'setNull', 'setDefault'];

const target = (fk: ForeignKeyDef): string =>
  `${fk.referencedSchema ? `${fk.referencedSchema}.` : ''}${fk.referencedTable} (${fk.referencedColumns.join(', ')})`;
const rowId = (fk: ForeignKeyDraft): string => fk.original ?? fk.key;
/** The names to pick from, with the current value first when it isn't one of them (or is still empty). */
const choices = (names: readonly string[], current: string): PickOption[] => [
  ...(names.includes(current)
    ? []
    : [{ value: current, label: current || t('structure.foreignKeys.chooseColumn') }]),
  ...names.map((name) => ({ value: name, label: name })),
];
const tableOptions = (fk: ForeignKeyDraft): PickOption[] =>
  tables.value.includes(fk.referencedTable)
    ? tables.value.map((name) => ({ value: name, label: name }))
    : [
        { value: fk.referencedTable, label: fk.referencedTable || t('structure.foreignKeys.chooseTable') },
        ...tables.value.map((name) => ({ value: name, label: name })),
      ];
const actionOptions = computed<PickOption[]>(() =>
  ACTIONS.map((action) => ({ value: action, label: t(`structure.foreignKeys.action.${action}`) })),
);
const state = (fk: ForeignKeyDraft) => props.editor?.stateOf('foreignKey', fk.key) ?? 'unchanged';
const columnNames = computed(
  () =>
    props.editor?.draft.columns.filter((c) => !c.dropped && c.name.trim()).map((c) => c.name.trim()) ?? [],
);

// The pickers: tables in the table's schema, and each referenced table's columns, loaded once.
const tables = shallowRef<string[]>([]);
const referencedColumns = shallowRef(new Map<string, string[]>());

async function loadColumns(table: string): Promise<void> {
  if (!table || referencedColumns.value.has(table)) return;
  referencedColumns.value.set(table, []);
  const ref = plain({ ...props.structure.ref, name: table, kind: 'table' as const });
  const structure = await feature.core.schema.table({ ref }).catch(() => null);
  referencedColumns.value.set(table, structure?.columns.map((c) => c.name) ?? []);
  triggerRef(referencedColumns);
}

onMounted(async () => {
  if (!props.editor) return;
  const { connectionId, database, schema } = props.structure.ref;
  const nodes = await feature.core.schema
    .objects({ connectionId, database, schema, kinds: ['table'] })
    .catch(() => []);
  tables.value = nodes.map((n) => n.ref.name).sort();
});

watch(
  () => props.editor?.draft.foreignKeys.map((fk) => fk.referencedTable) ?? [],
  (names) => names.forEach((name) => void loadColumns(name)),
  { immediate: true },
);

function setTable(fk: ForeignKeyDraft, table: string): void {
  fk.referencedTable = table;
  fk.referencedColumns = fk.referencedColumns.map(() => '');
}

function addPair(fk: ForeignKeyDraft): void {
  fk.columns.push('');
  fk.referencedColumns.push('');
}

function removePair(fk: ForeignKeyDraft, j: number): void {
  fk.columns.splice(j, 1);
  fk.referencedColumns.splice(j, 1);
}

function remove(fk: ForeignKeyDraft): void {
  if (!props.editor) return;
  if (fk.original === null) props.editor.undo(`foreignKey:${fk.key}`);
  else fk.dropped = !fk.dropped;
}
</script>

<template>
  <div class="flex flex-col gap-4" data-testid="structure.foreignKeys">
    <template v-if="!editor">
      <p v-if="structure.foreignKeys.length === 0" class="text-muted-foreground p-3 text-sm">
        {{ t('structure.foreignKeys.empty') }}
      </p>
      <CommonTable v-else>
        <CommonTableHeader>
          <CommonTableRow>
            <CommonTableHead>{{ t('structure.foreignKeys.name') }}</CommonTableHead>
            <CommonTableHead>{{ t('structure.foreignKeys.columns') }}</CommonTableHead>
            <CommonTableHead>{{ t('structure.foreignKeys.references') }}</CommonTableHead>
            <CommonTableHead>{{ t('structure.foreignKeys.onUpdate') }}</CommonTableHead>
            <CommonTableHead>{{ t('structure.foreignKeys.onDelete') }}</CommonTableHead>
          </CommonTableRow>
        </CommonTableHeader>
        <CommonTableBody>
          <CommonTableRow
            v-for="fk in structure.foreignKeys"
            :key="fk.name"
            :data-testid="`structure.foreignKey.${fk.name}`"
          >
            <CommonTableCell class="font-mono">{{ fk.name }}</CommonTableCell>
            <CommonTableCell class="font-mono">{{ fk.columns.join(', ') }}</CommonTableCell>
            <CommonTableCell class="font-mono">{{ target(fk) }}</CommonTableCell>
            <CommonTableCell>{{ t(`structure.foreignKeys.action.${fk.onUpdate}`) }}</CommonTableCell>
            <CommonTableCell>{{ t(`structure.foreignKeys.action.${fk.onDelete}`) }}</CommonTableCell>
          </CommonTableRow>
        </CommonTableBody>
      </CommonTable>
    </template>

    <template v-else>
      <CommonTable>
        <CommonTableHeader>
          <CommonTableRow>
            <CommonTableHead class="w-16"
              ><span class="sr-only">{{ t('structure.pending.state') }}</span></CommonTableHead
            >
            <CommonTableHead>{{ t('structure.foreignKeys.name') }}</CommonTableHead>
            <CommonTableHead>{{ t('structure.foreignKeys.references') }}</CommonTableHead>
            <CommonTableHead>{{ t('structure.foreignKeys.columns') }}</CommonTableHead>
            <CommonTableHead>{{ t('structure.foreignKeys.onUpdate') }}</CommonTableHead>
            <CommonTableHead>{{ t('structure.foreignKeys.onDelete') }}</CommonTableHead>
            <CommonTableHead class="w-8"
              ><span class="sr-only">{{ t('structure.foreignKeys.drop') }}</span></CommonTableHead
            >
          </CommonTableRow>
        </CommonTableHeader>
        <CommonTableBody>
          <CommonTableRow
            v-for="fk in editor.draft.foreignKeys"
            :key="fk.key"
            :data-testid="`structure.foreignKey.${rowId(fk)}`"
            :data-change="state(fk)"
            :class="{
              'bg-[var(--grid-inserted)]': state(fk) === 'added',
              'bg-[var(--grid-dirty)]': state(fk) === 'changed',
              'bg-[var(--grid-deleted)] line-through': state(fk) === 'dropped',
            }"
          >
            <CommonTableCell>
              <ChangeMarker :state="state(fk)" :test-id="`structure.foreignKey.${rowId(fk)}.marker`" />
            </CommonTableCell>
            <CommonTableCell>
              <CommonInput
                v-model="fk.name"
                class="h-7 min-w-32 font-mono text-xs"
                :placeholder="t('structure.indexes.autoName')"
                :aria-label="t('structure.foreignKeys.name')"
                :data-testid="`structure.foreignKey.${rowId(fk)}.name`"
              />
            </CommonTableCell>
            <CommonTableCell>
              <PickSelect
                :model-value="fk.referencedTable"
                :options="tableOptions(fk)"
                :label="t('structure.foreignKeys.references')"
                :test-id="`structure.foreignKey.${rowId(fk)}.table`"
                @update:model-value="(v) => setTable(fk, v)"
              />
            </CommonTableCell>
            <CommonTableCell>
              <div class="flex flex-col gap-1">
                <div v-for="(_, j) in fk.columns" :key="j" class="flex items-center gap-1">
                  <PickSelect
                    :model-value="fk.columns[j] ?? ''"
                    :options="choices(columnNames, fk.columns[j] ?? '')"
                    :label="t('structure.foreignKeys.localColumn', { n: j + 1 })"
                    :test-id="`structure.foreignKey.${rowId(fk)}.col.${j}.local`"
                    @update:model-value="(v) => (fk.columns[j] = v)"
                  />
                  <ArrowRight class="size-3.5 shrink-0" aria-hidden="true" />
                  <PickSelect
                    :model-value="fk.referencedColumns[j] ?? ''"
                    :options="
                      choices(referencedColumns.get(fk.referencedTable) ?? [], fk.referencedColumns[j] ?? '')
                    "
                    :label="t('structure.foreignKeys.referencedColumn', { n: j + 1 })"
                    :test-id="`structure.foreignKey.${rowId(fk)}.col.${j}.referenced`"
                    @update:model-value="(v) => (fk.referencedColumns[j] = v)"
                  />
                  <CommonButton
                    v-if="fk.columns.length > 1"
                    size="icon-xs"
                    variant="ghost"
                    :aria-label="t('structure.foreignKeys.removeColumn')"
                    :title="t('structure.foreignKeys.removeColumn')"
                    :data-testid="`structure.foreignKey.${rowId(fk)}.col.${j}.remove`"
                    @click="removePair(fk, j)"
                    ><X class="size-3.5"
                  /></CommonButton>
                </div>
                <CommonButton
                  size="sm"
                  variant="ghost"
                  class="self-start"
                  :data-testid="`structure.foreignKey.${rowId(fk)}.col.add`"
                  @click="addPair(fk)"
                >
                  <Plus class="size-3.5" /> {{ t('structure.foreignKeys.addColumn') }}
                </CommonButton>
              </div>
            </CommonTableCell>
            <CommonTableCell v-for="side in ['onUpdate', 'onDelete'] as const" :key="side">
              <PickSelect
                :model-value="fk[side]"
                :options="actionOptions"
                :label="t(`structure.foreignKeys.${side}`)"
                :test-id="`structure.foreignKey.${rowId(fk)}.${side}`"
                @update:model-value="(v) => (fk[side] = ACTIONS.find((a) => a === v) ?? 'noAction')"
              />
            </CommonTableCell>
            <CommonTableCell>
              <CommonButton
                size="icon-xs"
                variant="ghost"
                :aria-label="
                  fk.dropped ? t('structure.foreignKeys.restore') : t('structure.foreignKeys.drop')
                "
                :title="fk.dropped ? t('structure.foreignKeys.restore') : t('structure.foreignKeys.drop')"
                :data-testid="`structure.foreignKey.${rowId(fk)}.drop`"
                @click="remove(fk)"
              >
                <Undo2 v-if="fk.dropped" class="size-3.5" />
                <Trash2 v-else class="size-3.5" />
              </CommonButton>
            </CommonTableCell>
          </CommonTableRow>
        </CommonTableBody>
      </CommonTable>
      <CommonButton
        size="sm"
        variant="outline"
        class="self-start"
        data-testid="structure.foreignKeys.add"
        @click="editor.addForeignKey()"
      >
        <Plus class="size-3.5" /> {{ t('structure.foreignKeys.add') }}
      </CommonButton>
    </template>

    <section v-if="structure.referencedBy.length > 0" data-testid="structure.referencedBy">
      <h3 class="mb-1 px-2 text-text-3 text-caption font-semibold tracking-[0.06em] uppercase">
        {{ t('structure.foreignKeys.referencedBy') }}
      </h3>
      <ul class="px-2 font-mono text-xs">
        <li v-for="ref in structure.referencedBy" :key="`${ref.table}.${ref.name}`">
          {{
            t('structure.foreignKeys.referencedByItem', {
              table: `${ref.schema ? `${ref.schema}.` : ''}${ref.table}`,
              columns: ref.columns.join(', '),
              name: ref.name,
            })
          }}
        </li>
      </ul>
    </section>
  </div>
</template>
