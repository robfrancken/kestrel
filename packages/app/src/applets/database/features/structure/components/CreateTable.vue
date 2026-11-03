<script setup lang="ts">
import type { DataTypeSpec, StructureOperation, TableStructure } from '@suite/contracts';
import {
  CommonButton,
  CommonCheckbox,
  CommonInput,
  CommonLabel,
  CommonTabs,
  CommonTabsContent,
  CommonTabsList,
  CommonTabsTrigger,
} from '@suite/ui-kit';
import { computed, onBeforeUnmount, onMounted, reactive, shallowRef, useId } from 'vue';

import type { TabOf } from '#app/shell/types';
import { useFeature, useT } from '../composables/context';
import { tableDefinition, typeText } from '../composables/diff';
import { createStagedEditor, useStagedStore } from '../stores/staged';
import type { StructurePayload } from '../types';
import PickSelect from './PickSelect.vue';
import ReviewDialog from './ReviewDialog.vue';
import ColumnsSection from './sections/ColumnsSection.vue';
import ConstraintsSection from './sections/ConstraintsSection.vue';
import ForeignKeysSection from './sections/ForeignKeysSection.vue';
import IndexesSection from './sections/IndexesSection.vue';
import InfoSection from './sections/InfoSection.vue';

// Create table (WP 2.4 item 4): the structure editor in create mode. Name, columns, primary key, indexes, foreign
// keys, checks, comment and the engine's table options become one createTable operation, previewed and applied
// like any change; the new table then opens in this tab.
type CreatePayload = Extract<StructurePayload, { mode: 'create' }>;
const props = defineProps<{ tab: TabOf<CreatePayload> }>();
/** Per editor, so two create-table tabs on screen (WP 5.14) never share an id. */
const uid = useId();
const fieldId = (part: string): string => `${uid}-${part}`;
const feature = useFeature();
const t = useT();
const staged = useStagedStore();

const { connectionId, database, schema } = props.tab.payload;
const engine = feature.context.get('connection.engine');
const mysqlFamily = engine === 'mysql' || engine === 'mariadb';

const empty: TableStructure = {
  ref: { connectionId, database, schema, name: '', kind: 'table' },
  columns: [],
  primaryKey: null,
  indexes: [],
  foreignKeys: [],
  referencedBy: [],
  checks: [],
  uniques: [],
  triggers: [],
  comment: null,
  info: {},
  definition: null,
};
// Every column is new, so every engine can order them.
const editor = createStagedEditor(empty, { columnReorder: true });
editor.addColumn();

const name = shallowRef('');
// Closing asks only once something was entered: the starter column alone isn't work to lose.
staged.set(
  props.tab.id,
  editor,
  () =>
    name.value.trim() !== '' ||
    editor.draft.columns.some((c) => c.name.trim() !== '' || typeText(c.type) !== '') ||
    editor.draft.columns.length > 1 ||
    [editor.draft.indexes, editor.draft.foreignKeys, editor.draft.checks, editor.draft.uniques].some(
      (list) => list.length > 0,
    ) ||
    editor.draft.comment.trim() !== '',
);
const options = reactive<Record<string, string>>({});
const section = shallowRef('columns');
const types = shallowRef<DataTypeSpec[]>([]);
const reviewing = shallowRef(false);

const definition = computed(() =>
  tableDefinition(editor.draft, { database, schema, name: name.value, options: { ...options } }),
);
const operation = computed<StructureOperation>(() => ({ kind: 'createTable', table: definition.value }));
// UI clarity: why Review CREATE TABLE is disabled, or null when it isn't.
const reviewBlocked = computed(() => {
  if (definition.value.name === '') return t('structure.create.blocked.name');
  if (definition.value.columns.length === 0) return t('structure.create.blocked.columns');
  if (!editor.draft.columns.every((c) => c.dropped || (c.name.trim() !== '' && typeText(c.type) !== '')))
    return t('structure.create.blocked.columnParts');
  return null;
});

const ENGINES = ['', 'InnoDB', 'MyISAM', 'MEMORY', 'ARCHIVE'];

function setFlag(key: string, on: boolean | 'indeterminate'): void {
  options[key] = on === true ? 'true' : '';
}

function applied(): void {
  reviewing.value = false;
  const table = definition.value.name;
  feature.toasts.show({ kind: 'success', title: t('structure.create.created', { name: table }) });
  const ref = { connectionId, database, schema, name: table, kind: 'table' as const };
  const payload: StructurePayload = { mode: 'edit', ref };
  feature.tabs.open(
    { type: 'structure', title: table, connectionId, pinned: false, payload },
    { replaceId: props.tab.id, activate: true },
  );
}

onMounted(async () => {
  types.value = await feature.core.schema.types({ connectionId, database }).catch(() => []);
});
onBeforeUnmount(() => staged.dispose(props.tab.id));
</script>

<template>
  <div class="flex h-full min-h-0 flex-col" data-testid="structure.create">
    <div class="mx-2 mt-2 flex items-center gap-2">
      <CommonLabel :for="fieldId('name')">{{ t('structure.create.name') }}</CommonLabel>
      <CommonInput
        :id="fieldId('name')"
        v-model="name"
        class="h-8 w-64 font-mono"
        data-testid="structure.create.name"
      />
      <span v-if="schema" class="text-muted-foreground text-xs">{{
        t('structure.create.inSchema', { schema })
      }}</span>
      <!-- A disabled button gets no pointer events: the wrapper carries the reason's tooltip. -->
      <span
        class="ml-auto inline-flex"
        :title="reviewBlocked ?? undefined"
        :tabindex="reviewBlocked ? 0 : undefined"
        data-testid="structure.toolbar.review.reason"
      >
        <CommonButton
          size="sm"
          :disabled="reviewBlocked !== null"
          data-testid="structure.toolbar.review"
          @click="reviewing = true"
        >
          {{ t('structure.create.review') }}
        </CommonButton>
      </span>
    </div>
    <CommonTabs v-model="section" class="flex min-h-0 flex-1 flex-col">
      <CommonTabsList class="mx-2 mt-2 self-start">
        <CommonTabsTrigger
          v-for="id in ['columns', 'indexes', 'foreignKeys', 'constraints', 'options']"
          :key="id"
          :value="id"
          :data-testid="`structure.section.${id}`"
        >
          {{ t(`structure.section.${id}`) }}
        </CommonTabsTrigger>
      </CommonTabsList>
      <div class="min-h-0 flex-1 overflow-auto p-2">
        <CommonTabsContent value="columns">
          <ColumnsSection :structure="empty" :editor="editor" :types="types" />
        </CommonTabsContent>
        <CommonTabsContent value="indexes">
          <IndexesSection :structure="empty" :editor="editor" />
        </CommonTabsContent>
        <CommonTabsContent value="foreignKeys">
          <ForeignKeysSection :structure="empty" :editor="editor" />
        </CommonTabsContent>
        <CommonTabsContent value="constraints">
          <ConstraintsSection :structure="empty" :editor="editor" />
        </CommonTabsContent>
        <CommonTabsContent value="options">
          <div class="flex flex-col gap-3" data-testid="structure.options">
            <InfoSection :structure="empty" :editor="editor" />
            <div class="grid grid-cols-[max-content_1fr] items-center gap-x-6 gap-y-2 px-3 text-sm">
              <template v-if="mysqlFamily">
                <CommonLabel>{{ t('structure.create.option.engine') }}</CommonLabel>
                <PickSelect
                  :model-value="options['engine'] ?? ''"
                  :options="
                    ENGINES.map((e) => ({ value: e, label: e || t('structure.create.option.default') }))
                  "
                  :label="t('structure.create.option.engine')"
                  test-id="structure.create.option.engine"
                  @update:model-value="(v) => (options['engine'] = v)"
                />
                <CommonLabel :for="fieldId('charset')">{{
                  t('structure.create.option.charset')
                }}</CommonLabel>
                <CommonInput
                  :id="fieldId('charset')"
                  v-model="options['charset']"
                  class="h-7 w-48 font-mono text-xs"
                  data-testid="structure.create.option.charset"
                />
                <CommonLabel :for="fieldId('collate')">{{
                  t('structure.create.option.collate')
                }}</CommonLabel>
                <CommonInput
                  :id="fieldId('collate')"
                  v-model="options['collate']"
                  class="h-7 w-48 font-mono text-xs"
                  data-testid="structure.create.option.collate"
                />
              </template>
              <template v-else-if="engine === 'sqlite'">
                <CommonLabel :for="fieldId('strict')">{{ t('structure.create.option.strict') }}</CommonLabel>
                <CommonCheckbox
                  :id="fieldId('strict')"
                  :model-value="options['strict'] === 'true'"
                  data-testid="structure.create.option.strict"
                  @update:model-value="(on) => setFlag('strict', on)"
                />
                <CommonLabel :for="fieldId('rowid')">{{
                  t('structure.create.option.withoutRowid')
                }}</CommonLabel>
                <CommonCheckbox
                  :id="fieldId('rowid')"
                  :model-value="options['withoutRowid'] === 'true'"
                  data-testid="structure.create.option.withoutRowid"
                  @update:model-value="(on) => setFlag('withoutRowid', on)"
                />
              </template>
              <p v-else class="text-muted-foreground col-span-2">{{ t('structure.create.option.none') }}</p>
            </div>
          </div>
        </CommonTabsContent>
      </div>
    </CommonTabs>
    <ReviewDialog
      v-if="reviewing"
      :op="operation"
      :target="{ connectionId, database }"
      :title="t('structure.create.reviewTitle', { name: definition.name })"
      @close="reviewing = false"
      @applied="applied"
    />
  </div>
</template>
