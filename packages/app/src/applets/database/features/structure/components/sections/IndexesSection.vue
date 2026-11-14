<script setup lang="ts">
import type { IndexDef, TableStructure } from '@suite/contracts';
import {
  CommonButton,
  CommonCheckbox,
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

import { useFeature, useT } from '#app/applets/database/features/structure/composables/context';
import type { IndexColumnDraft, IndexDraft } from '#app/applets/database/features/structure/composables/diff';
import { serverEngine } from '#app/applets/database/features/structure/composables/engine-options';
import type { StagedEditor } from '#app/applets/database/features/structure/stores/staged';
import PickSelect, { type PickOption } from '../PickSelect.vue';
import ChangeMarker from './ChangeMarker.vue';

// Indexes (WP 2.4 items 1–2): columns with order and expressions, unique, method and the partial WHERE. The primary
// key's index is edited with the key toggle and unique constraints' indexes under Constraints, so neither is listed
// as editable. An index can't be altered in place: a changed one is dropped and added again.
const props = defineProps<{ structure: TableStructure; editor: StagedEditor | null }>();
const feature = useFeature();
const t = useT();
const EXPRESSION = '__expression__';

const columnsText = (index: IndexDef): string =>
  index.columns
    .map((c) => `${c.name ?? `(${c.expression ?? ''})`}${c.order ? ` ${c.order.toUpperCase()}` : ''}`)
    .join(', ');

const fixed = computed(() =>
  props.structure.indexes.filter((i) => i.primary || props.structure.uniques.some((u) => u.name === i.name)),
);
const columnNames = computed(
  () =>
    props.editor?.draft.columns.filter((c) => !c.dropped && c.name.trim()).map((c) => c.name.trim()) ?? [],
);
// CONCURRENTLY is PostgreSQL's own: a PostgreSQL connection detected as CockroachDB (WP 5.6) isn't offered it.
const postgres = computed(() => serverEngine(props.structure.ref.connectionId) === 'postgres');
// An engine without indexes (Amazon Redshift, WP 5.6) lists none in its objectKinds: nothing offers to add one.
const canAdd = computed(
  () => feature.context.get('connection.capabilities')?.objectKinds.includes('index') ?? true,
);
const rowId = (index: IndexDraft): string => index.original ?? index.key;
const nameOptions = (column: IndexColumnDraft): PickOption[] => [
  ...(column.name !== null && !columnNames.value.includes(column.name)
    ? [{ value: column.name, label: column.name }]
    : []),
  ...columnNames.value.map((name) => ({ value: name, label: name })),
  { value: EXPRESSION, label: t('structure.indexes.expression') },
];
const orderOptions = computed<PickOption[]>(() => [
  { value: '', label: t('structure.indexes.orderDefault') },
  { value: 'asc', label: t('structure.indexes.asc') },
  { value: 'desc', label: t('structure.indexes.desc') },
]);
const state = (index: IndexDraft) => props.editor?.stateOf('index', index.key) ?? 'unchanged';

function setColumn(column: IndexColumnDraft, value: string): void {
  if (value === EXPRESSION) {
    column.expression = column.expression ?? '';
    column.name = null;
  } else {
    column.name = value;
    column.expression = null;
  }
}

function remove(index: IndexDraft): void {
  if (!props.editor) return;
  if (index.original === null) props.editor.undo(`index:${index.key}`);
  else index.dropped = !index.dropped;
}
</script>

<template>
  <div class="flex flex-col gap-2" data-testid="structure.indexes">
    <template v-if="!editor">
      <p v-if="structure.indexes.length === 0" class="text-muted-foreground p-3 text-sm">
        {{ t('structure.indexes.empty') }}
      </p>
      <CommonTable v-else>
        <CommonTableHeader>
          <CommonTableRow>
            <CommonTableHead>{{ t('structure.indexes.name') }}</CommonTableHead>
            <CommonTableHead>{{ t('structure.indexes.columns') }}</CommonTableHead>
            <CommonTableHead>{{ t('structure.indexes.unique') }}</CommonTableHead>
            <CommonTableHead>{{ t('structure.indexes.method') }}</CommonTableHead>
            <CommonTableHead>{{ t('structure.indexes.where') }}</CommonTableHead>
          </CommonTableRow>
        </CommonTableHeader>
        <CommonTableBody>
          <CommonTableRow
            v-for="index in structure.indexes"
            :key="index.name"
            :data-testid="`structure.index.${index.name}`"
          >
            <CommonTableCell class="font-mono">
              {{ index.name }}
              <span v-if="index.primary" class="text-muted-foreground ml-1 text-xs">{{
                t('structure.indexes.primary')
              }}</span>
            </CommonTableCell>
            <CommonTableCell class="font-mono">{{ columnsText(index) }}</CommonTableCell>
            <CommonTableCell>{{
              index.unique ? t('structure.columns.yes') : t('structure.columns.no')
            }}</CommonTableCell>
            <CommonTableCell class="font-mono">{{ index.method ?? '' }}</CommonTableCell>
            <CommonTableCell class="font-mono">{{ index.where ?? '' }}</CommonTableCell>
          </CommonTableRow>
        </CommonTableBody>
      </CommonTable>
    </template>

    <template v-else>
      <ul v-if="fixed.length > 0" class="text-muted-foreground px-2 text-xs">
        <li v-for="index in fixed" :key="index.name" :data-testid="`structure.index.${index.name}`">
          {{
            t('structure.indexes.fixed', {
              name: index.name,
              columns: columnsText(index),
              role: index.primary ? t('structure.indexes.primary') : t('structure.indexes.ofConstraint'),
            })
          }}
        </li>
      </ul>
      <CommonTable>
        <CommonTableHeader>
          <CommonTableRow>
            <CommonTableHead class="w-16"
              ><span class="sr-only">{{ t('structure.pending.state') }}</span></CommonTableHead
            >
            <CommonTableHead>{{ t('structure.indexes.name') }}</CommonTableHead>
            <CommonTableHead>{{ t('structure.indexes.columns') }}</CommonTableHead>
            <CommonTableHead>{{ t('structure.indexes.unique') }}</CommonTableHead>
            <CommonTableHead>{{ t('structure.indexes.method') }}</CommonTableHead>
            <CommonTableHead>{{ t('structure.indexes.where') }}</CommonTableHead>
            <CommonTableHead v-if="postgres">{{ t('structure.indexes.concurrently') }}</CommonTableHead>
            <CommonTableHead class="w-8"
              ><span class="sr-only">{{ t('structure.indexes.drop') }}</span></CommonTableHead
            >
          </CommonTableRow>
        </CommonTableHeader>
        <CommonTableBody>
          <CommonTableRow
            v-for="index in editor.draft.indexes"
            :key="index.key"
            :data-testid="`structure.index.${rowId(index)}`"
            :data-change="state(index)"
            :class="{
              'bg-[var(--grid-inserted)]': state(index) === 'added',
              'bg-[var(--grid-dirty)]': state(index) === 'changed',
              'bg-[var(--grid-deleted)] line-through': state(index) === 'dropped',
            }"
          >
            <CommonTableCell>
              <ChangeMarker :state="state(index)" :test-id="`structure.index.${rowId(index)}.marker`" />
            </CommonTableCell>
            <CommonTableCell>
              <CommonInput
                v-model="index.name"
                class="h-7 min-w-32 font-mono text-xs"
                :placeholder="t('structure.indexes.autoName')"
                :aria-label="t('structure.indexes.name')"
                :data-testid="`structure.index.${rowId(index)}.name`"
              />
            </CommonTableCell>
            <CommonTableCell>
              <div class="flex flex-col gap-1">
                <div v-for="(column, j) in index.columns" :key="j" class="flex items-center gap-1">
                  <PickSelect
                    :model-value="column.name ?? EXPRESSION"
                    :options="nameOptions(column)"
                    :label="t('structure.indexes.column', { n: j + 1 })"
                    :test-id="`structure.index.${rowId(index)}.col.${j}.name`"
                    @update:model-value="(v) => setColumn(column, v)"
                  />
                  <CommonInput
                    v-if="column.name === null"
                    :model-value="column.expression ?? ''"
                    class="h-7 min-w-28 font-mono text-xs"
                    :aria-label="t('structure.indexes.expression')"
                    :data-testid="`structure.index.${rowId(index)}.col.${j}.expression`"
                    @update:model-value="(v) => (column.expression = String(v))"
                  />
                  <PickSelect
                    :model-value="column.order ?? ''"
                    :options="orderOptions"
                    :label="t('structure.indexes.order')"
                    :test-id="`structure.index.${rowId(index)}.col.${j}.order`"
                    @update:model-value="(v) => (column.order = v === 'asc' || v === 'desc' ? v : null)"
                  />
                  <CommonButton
                    v-if="index.columns.length > 1"
                    size="icon-xs"
                    variant="ghost"
                    :aria-label="t('structure.indexes.removeColumn')"
                    :title="t('structure.indexes.removeColumn')"
                    :data-testid="`structure.index.${rowId(index)}.col.${j}.remove`"
                    @click="index.columns.splice(j, 1)"
                    ><X class="size-3.5"
                  /></CommonButton>
                </div>
                <CommonButton
                  size="sm"
                  variant="ghost"
                  class="self-start"
                  :data-testid="`structure.index.${rowId(index)}.col.add`"
                  @click="index.columns.push({ name: columnNames[0] ?? null, expression: null, order: null })"
                >
                  <Plus class="size-3.5" /> {{ t('structure.indexes.addColumn') }}
                </CommonButton>
              </div>
            </CommonTableCell>
            <CommonTableCell>
              <CommonCheckbox
                :model-value="index.unique"
                :aria-label="t('structure.indexes.unique')"
                :data-testid="`structure.index.${rowId(index)}.unique`"
                @update:model-value="(on) => (index.unique = on === true)"
              />
            </CommonTableCell>
            <CommonTableCell>
              <CommonInput
                v-model="index.method"
                class="h-7 w-20 font-mono text-xs"
                :aria-label="t('structure.indexes.method')"
                :data-testid="`structure.index.${rowId(index)}.method`"
              />
            </CommonTableCell>
            <CommonTableCell>
              <CommonInput
                v-model="index.where"
                class="h-7 min-w-28 font-mono text-xs"
                :aria-label="t('structure.indexes.where')"
                :data-testid="`structure.index.${rowId(index)}.where`"
              />
            </CommonTableCell>
            <CommonTableCell v-if="postgres">
              <CommonCheckbox
                v-if="index.original === null"
                :model-value="index.concurrently"
                :aria-label="t('structure.indexes.concurrently')"
                :data-testid="`structure.index.${rowId(index)}.concurrently`"
                @update:model-value="(on) => (index.concurrently = on === true)"
              />
            </CommonTableCell>
            <CommonTableCell>
              <CommonButton
                size="icon-xs"
                variant="ghost"
                :aria-label="index.dropped ? t('structure.indexes.restore') : t('structure.indexes.drop')"
                :title="index.dropped ? t('structure.indexes.restore') : t('structure.indexes.drop')"
                :data-testid="`structure.index.${rowId(index)}.drop`"
                @click="remove(index)"
              >
                <Undo2 v-if="index.dropped" class="size-3.5" />
                <Trash2 v-else class="size-3.5" />
              </CommonButton>
            </CommonTableCell>
          </CommonTableRow>
        </CommonTableBody>
      </CommonTable>
      <CommonButton
        v-if="canAdd"
        size="sm"
        variant="outline"
        class="self-start"
        data-testid="structure.indexes.add"
        @click="editor.addIndex()"
      >
        <Plus class="size-3.5" /> {{ t('structure.indexes.add') }}
      </CommonButton>
    </template>
  </div>
</template>
