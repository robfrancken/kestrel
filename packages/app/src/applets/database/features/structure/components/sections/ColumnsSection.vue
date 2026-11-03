<script setup lang="ts">
import type { ColumnDef, DataTypeSpec, TableStructure } from '@suite/contracts';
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
  CommonToggle,
} from '@suite/ui-kit';
import { ArrowDown, ArrowUp, GripVertical, KeyRound, Plus, Trash2, Undo2 } from '@lucide/vue';
import { shallowRef } from 'vue';

import { useT } from '#app/applets/database/features/structure/composables/context';
import type { ColumnDraft } from '#app/applets/database/features/structure/composables/diff';
import type { StagedEditor } from '#app/applets/database/features/structure/stores/staged';
import type {
  ColumnField,
  StructureLimits,
} from '#app/applets/database/features/structure/composables/limits';
import DefaultEditor from '../DefaultEditor.vue';
import TypePicker from '../TypePicker.vue';
import ChangeMarker from './ChangeMarker.vue';

// Columns (WP 2.4 items 1–2): name, type, nullable, default, auto-increment or identity, comment and collation.
// With an editor the rows are forms; generated columns stay read-only in v1. The key toggle edits the primary key,
// and new columns can be moved (drag, or the arrow buttons) where the engine can place columns.
// WP 5.5: on an engine that takes only some changes, `limits` hides the key toggle, Add and Drop it doesn't list, and
// disables an existing column's fields it can't change, with the reason as their tooltip.
const props = withDefaults(
  defineProps<{
    structure: TableStructure;
    editor: StagedEditor | null;
    types?: readonly DataTypeSpec[];
    limits?: StructureLimits | null;
  }>(),
  { types: () => [], limits: null },
);
const t = useT();

function increment(column: ColumnDef): string {
  if (column.identity) return t(`structure.columns.identity.${column.identity}`);
  return column.autoIncrement ? t('structure.columns.yes') : '';
}

const rowId = (column: ColumnDraft): string => column.original ?? column.key;
/** Why an existing column's `field` can't change here, or undefined when it can. */
const locked = (column: ColumnDraft, field: ColumnField): string | undefined =>
  column.original !== null && props.limits && !props.limits.field(field)
    ? t('structure.columns.partLocked')
    : undefined;
const allows = (kind: 'setPrimaryKey' | 'addColumn' | 'dropColumn'): boolean =>
  props.limits?.change(kind) ?? true;
// UI clarity: why a row's move or key control is disabled, or null when it isn't.
const moveBlocked = (index: number, step: -1 | 1): string | null => {
  if (step === -1 && index === 0) return t('structure.columns.firstAlready');
  if (step === 1 && index === (props.editor?.draft.columns.length ?? 0) - 1)
    return t('structure.columns.lastAlready');
  return null;
};
const keyBlocked = (column: ColumnDraft): string | null =>
  column.dropped ? t('structure.columns.keepFirst') : null;
const state = (column: ColumnDraft) => props.editor?.stateOf('column', column.key) ?? 'unchanged';
const generatedOf = (column: ColumnDraft) =>
  props.structure.columns.find((c) => c.name === column.original)?.generated ?? null;

function remove(column: ColumnDraft): void {
  if (!props.editor) return;
  if (column.original === null) props.editor.undo(`column:${column.key}:add`);
  else column.dropped = !column.dropped;
}

const dragging = shallowRef<string | null>(null);
function drop(index: number): void {
  if (dragging.value && props.editor) props.editor.moveColumn(dragging.value, index);
  dragging.value = null;
}
</script>

<template>
  <div data-testid="structure.columns">
    <CommonTable v-if="!editor">
      <CommonTableHeader>
        <CommonTableRow>
          <CommonTableHead class="w-8"
            ><span class="sr-only">{{ t('structure.columns.primaryKey') }}</span></CommonTableHead
          >
          <CommonTableHead>{{ t('structure.columns.name') }}</CommonTableHead>
          <CommonTableHead>{{ t('structure.columns.type') }}</CommonTableHead>
          <CommonTableHead>{{ t('structure.columns.nullable') }}</CommonTableHead>
          <CommonTableHead>{{ t('structure.columns.default') }}</CommonTableHead>
          <CommonTableHead>{{ t('structure.columns.autoIncrement') }}</CommonTableHead>
          <CommonTableHead>{{ t('structure.columns.comment') }}</CommonTableHead>
          <CommonTableHead>{{ t('structure.columns.collation') }}</CommonTableHead>
        </CommonTableRow>
      </CommonTableHeader>
      <CommonTableBody>
        <CommonTableRow
          v-for="column in structure.columns"
          :key="column.name"
          :data-testid="`structure.column.${column.name}`"
          :data-type="column.dataType"
          :data-generated="column.generated ? 'true' : 'false'"
        >
          <CommonTableCell>
            <span v-if="column.isPrimaryKey" class="text-warning inline-flex items-center gap-0.5">
              <KeyRound class="size-3.5" aria-hidden="true" />
              <span class="text-[10px] font-semibold">{{ t('structure.columns.pk') }}</span>
            </span>
          </CommonTableCell>
          <CommonTableCell class="font-mono">{{ column.name }}</CommonTableCell>
          <CommonTableCell class="font-mono">{{ column.dataType }}</CommonTableCell>
          <CommonTableCell>{{
            column.nullable ? t('structure.columns.yes') : t('structure.columns.no')
          }}</CommonTableCell>
          <CommonTableCell class="font-mono">
            <template v-if="column.generated">{{
              t(
                column.generated.stored ? 'structure.columns.generatedStored' : 'structure.columns.generated',
                {
                  expression: column.generated.expression,
                },
              )
            }}</template>
            <template v-else>{{ column.default ?? '' }}</template>
          </CommonTableCell>
          <CommonTableCell>{{ increment(column) }}</CommonTableCell>
          <CommonTableCell>{{ column.comment ?? '' }}</CommonTableCell>
          <CommonTableCell class="font-mono">{{ column.collation ?? '' }}</CommonTableCell>
        </CommonTableRow>
      </CommonTableBody>
    </CommonTable>

    <template v-else>
      <CommonTable>
        <CommonTableHeader>
          <CommonTableRow>
            <CommonTableHead class="w-16"
              ><span class="sr-only">{{ t('structure.pending.state') }}</span></CommonTableHead
            >
            <CommonTableHead v-if="editor.columnReorder" class="w-14"
              ><span class="sr-only">{{ t('structure.columns.move') }}</span></CommonTableHead
            >
            <CommonTableHead class="w-8"
              ><span class="sr-only">{{ t('structure.columns.primaryKey') }}</span></CommonTableHead
            >
            <CommonTableHead>{{ t('structure.columns.name') }}</CommonTableHead>
            <CommonTableHead>{{ t('structure.columns.type') }}</CommonTableHead>
            <CommonTableHead>{{ t('structure.columns.nullable') }}</CommonTableHead>
            <CommonTableHead>{{ t('structure.columns.default') }}</CommonTableHead>
            <CommonTableHead>{{ t('structure.columns.autoIncrement') }}</CommonTableHead>
            <CommonTableHead>{{ t('structure.columns.comment') }}</CommonTableHead>
            <CommonTableHead>{{ t('structure.columns.collation') }}</CommonTableHead>
            <CommonTableHead class="w-8"
              ><span class="sr-only">{{ t('structure.columns.drop') }}</span></CommonTableHead
            >
          </CommonTableRow>
        </CommonTableHeader>
        <CommonTableBody>
          <CommonTableRow
            v-for="(column, index) in editor.draft.columns"
            :key="column.key"
            :data-testid="`structure.column.${rowId(column)}`"
            :data-change="state(column)"
            :data-type="column.type.raw ?? column.type.base"
            :data-generated="column.generated ? 'true' : 'false'"
            :class="{
              'bg-[var(--grid-inserted)]': state(column) === 'added',
              'bg-[var(--grid-dirty)]': state(column) === 'changed',
              'bg-[var(--grid-deleted)] line-through': state(column) === 'dropped',
            }"
            @dragover.prevent
            @drop.prevent="drop(index)"
          >
            <CommonTableCell>
              <ChangeMarker :state="state(column)" :test-id="`structure.column.${rowId(column)}.marker`" />
            </CommonTableCell>
            <CommonTableCell v-if="editor.columnReorder">
              <div v-if="column.original === null" class="flex items-center">
                <span
                  draggable="true"
                  class="text-muted-foreground cursor-grab"
                  :data-testid="`structure.column.${rowId(column)}.drag`"
                  @dragstart="dragging = column.key"
                  @dragend="dragging = null"
                >
                  <GripVertical class="size-4" aria-hidden="true" />
                </span>
                <!-- A disabled button gets no pointer events: the wrapper carries the reason's tooltip. -->
                <span
                  class="inline-flex"
                  :title="moveBlocked(index, -1) ?? undefined"
                  :tabindex="moveBlocked(index, -1) ? 0 : undefined"
                  :data-testid="`structure.column.${rowId(column)}.up.reason`"
                >
                  <CommonButton
                    size="icon-xs"
                    variant="ghost"
                    :aria-label="t('structure.columns.moveUp')"
                    :title="t('structure.columns.moveUp')"
                    :disabled="moveBlocked(index, -1) !== null"
                    :data-testid="`structure.column.${rowId(column)}.up`"
                    @click="editor.moveColumn(column.key, index - 1)"
                    ><ArrowUp class="size-3.5"
                  /></CommonButton>
                </span>
                <span
                  class="inline-flex"
                  :title="moveBlocked(index, 1) ?? undefined"
                  :tabindex="moveBlocked(index, 1) ? 0 : undefined"
                  :data-testid="`structure.column.${rowId(column)}.down.reason`"
                >
                  <CommonButton
                    size="icon-xs"
                    variant="ghost"
                    :aria-label="t('structure.columns.moveDown')"
                    :title="t('structure.columns.moveDown')"
                    :disabled="moveBlocked(index, 1) !== null"
                    :data-testid="`structure.column.${rowId(column)}.down`"
                    @click="editor.moveColumn(column.key, index + 1)"
                    ><ArrowDown class="size-3.5"
                  /></CommonButton>
                </span>
              </div>
            </CommonTableCell>
            <template v-if="column.generated">
              <CommonTableCell />
              <CommonTableCell class="font-mono">{{ column.name }}</CommonTableCell>
              <CommonTableCell class="font-mono">{{ column.type.raw }}</CommonTableCell>
              <CommonTableCell>{{
                column.nullable ? t('structure.columns.yes') : t('structure.columns.no')
              }}</CommonTableCell>
              <CommonTableCell class="font-mono" colspan="5">{{
                t('structure.columns.generated', { expression: generatedOf(column)?.expression ?? '' })
              }}</CommonTableCell>
            </template>
            <template v-else>
              <CommonTableCell>
                <span
                  v-if="allows('setPrimaryKey')"
                  class="inline-flex"
                  :title="keyBlocked(column) ?? undefined"
                  :tabindex="keyBlocked(column) ? 0 : undefined"
                  :data-testid="`structure.column.${rowId(column)}.pk.reason`"
                >
                  <CommonToggle
                    size="sm"
                    :model-value="column.primaryKey"
                    :disabled="keyBlocked(column) !== null"
                    :aria-label="t('structure.columns.primaryKeyOf', { name: column.name })"
                    :title="t('structure.columns.primaryKeyOf', { name: column.name })"
                    :data-testid="`structure.column.${rowId(column)}.pk`"
                    @update:model-value="(on: boolean) => (column.primaryKey = on)"
                  >
                    <KeyRound class="size-3.5" aria-hidden="true" />
                  </CommonToggle>
                </span>
              </CommonTableCell>
              <CommonTableCell>
                <CommonInput
                  v-model="column.name"
                  class="h-7 min-w-28 font-mono text-xs"
                  :disabled="column.dropped || locked(column, 'name') !== undefined"
                  :title="locked(column, 'name')"
                  :aria-label="t('structure.columns.name')"
                  :data-testid="`structure.column.${rowId(column)}.name`"
                />
              </CommonTableCell>
              <CommonTableCell>
                <TypePicker
                  v-model="column.type"
                  :types="types"
                  :label="t('structure.columns.type')"
                  :disabled="locked(column, 'type') !== undefined"
                  :title="locked(column, 'type')"
                  :test-id="`structure.column.${rowId(column)}.type`"
                />
              </CommonTableCell>
              <CommonTableCell>
                <CommonCheckbox
                  :model-value="column.nullable"
                  :disabled="locked(column, 'nullable') !== undefined"
                  :title="locked(column, 'nullable')"
                  :aria-label="t('structure.columns.nullable')"
                  :data-testid="`structure.column.${rowId(column)}.nullable`"
                  @update:model-value="(on) => (column.nullable = on === true)"
                />
              </CommonTableCell>
              <CommonTableCell>
                <DefaultEditor
                  v-model="column.default"
                  :label="t('structure.columns.default')"
                  :disabled="locked(column, 'default') !== undefined"
                  :title="locked(column, 'default')"
                  :test-id="`structure.column.${rowId(column)}.default`"
                />
              </CommonTableCell>
              <CommonTableCell>
                <CommonCheckbox
                  :model-value="column.autoIncrement"
                  :disabled="locked(column, 'autoIncrement') !== undefined"
                  :title="locked(column, 'autoIncrement')"
                  :aria-label="t('structure.columns.autoIncrement')"
                  :data-testid="`structure.column.${rowId(column)}.autoIncrement`"
                  @update:model-value="(on) => (column.autoIncrement = on === true)"
                />
              </CommonTableCell>
              <CommonTableCell>
                <CommonInput
                  v-model="column.comment"
                  class="h-7 min-w-24 text-xs"
                  :disabled="locked(column, 'comment') !== undefined"
                  :title="locked(column, 'comment')"
                  :aria-label="t('structure.columns.comment')"
                  :data-testid="`structure.column.${rowId(column)}.comment`"
                />
              </CommonTableCell>
              <CommonTableCell>
                <CommonInput
                  v-model="column.collation"
                  class="h-7 w-28 font-mono text-xs"
                  :disabled="locked(column, 'collation') !== undefined"
                  :title="locked(column, 'collation')"
                  :aria-label="t('structure.columns.collation')"
                  :data-testid="`structure.column.${rowId(column)}.collation`"
                />
              </CommonTableCell>
              <CommonTableCell>
                <CommonButton
                  v-if="column.original === null || allows('dropColumn')"
                  size="icon-xs"
                  variant="ghost"
                  :aria-label="
                    column.dropped
                      ? t('structure.columns.restoreOf', { name: column.name })
                      : t('structure.columns.dropOf', { name: column.name })
                  "
                  :title="
                    column.dropped
                      ? t('structure.columns.restoreOf', { name: column.name })
                      : t('structure.columns.dropOf', { name: column.name })
                  "
                  :data-testid="`structure.column.${rowId(column)}.drop`"
                  @click="remove(column)"
                >
                  <Undo2 v-if="column.dropped" class="size-3.5" />
                  <Trash2 v-else class="size-3.5" />
                </CommonButton>
              </CommonTableCell>
            </template>
          </CommonTableRow>
        </CommonTableBody>
      </CommonTable>
      <CommonButton
        v-if="allows('addColumn')"
        size="sm"
        variant="outline"
        class="mt-2"
        data-testid="structure.columns.add"
        @click="editor.addColumn()"
      >
        <Plus class="size-3.5" /> {{ t('structure.columns.add') }}
      </CommonButton>
    </template>
  </div>
</template>
