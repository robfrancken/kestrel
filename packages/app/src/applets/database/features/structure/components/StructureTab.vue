<script setup lang="ts">
import type {
  TableChange,
  DataTypeSpec,
  EventPayload,
  SuiteError,
  StructureOperation,
  TableStructure,
} from '@suite/contracts';
import { isSuiteError } from '@suite/contracts';
import {
  CommonButton,
  CommonChip,
  CommonDropdownMenuItem,
  CommonIconTile,
  CommonNotice,
  CommonPageHeader,
  CommonSpinner,
  CommonStatusLine,
  CommonTabs,
  CommonTabsContent,
  CommonTabsList,
  CommonTabsTrigger,
} from '@suite/ui-kit';
import { Table2, Undo2 } from '@lucide/vue';
import { computed, onBeforeUnmount, onMounted, shallowRef, watch } from 'vue';

import EnvironmentBadge from '#app/shared/components/EnvironmentBadge.vue';
import ErrorBlock from '#app/shared/components/ErrorBlock.vue';
import TableViewSwitch from '#app/shared/components/TableViewSwitch.vue';
import { useConnectionsStore } from '#app/shell/stores/connections';
import type { TabOf } from '#app/shell/types';
import { useFeature, useT } from '../composables/context';
import { describeChange } from '../composables/describe';
import { structureLimits } from '../composables/limits';
import { createStagedEditor, useStagedStore, type StagedEditor } from '../stores/staged';
import { isRelation, plain, type StructurePayload } from '../types';
import CreateTable from './CreateTable.vue';
import ReviewDialog from './ReviewDialog.vue';
import StructureOverview from './StructureOverview.vue';
import ColumnsSection from './sections/ColumnsSection.vue';
import ConstraintsSection from './sections/ConstraintsSection.vue';
import DdlSection from './sections/DdlSection.vue';
import ForeignKeysSection from './sections/ForeignKeysSection.vue';
import IndexesSection from './sections/IndexesSection.vue';
import InfoSection from './sections/InfoSection.vue';
import TriggersSection from './sections/TriggersSection.vue';

// The structure tab (WP 2.4 items 1–2; UI-15, board NebStructure): the page header as the table's Data view draws it
// (a table tile, its name over chips for the connection, its columns and indexes, and the environment badge;
// "Change the structure…" and a ··· menu with Copy CREATE TABLE and Show in the ER diagram), the Data / Structure
// switch under it, then the structure read in words. "Change the structure…" opens the editor: one
// sub-tab per section of schema.table, plus the DDL and Info. Edits are staged, listed with an undo each, and
// reviewed as SQL before anything runs; while any are staged the editor stays open and the header's main button is
// "Review N changes". Views and materialized views are read-only. The tab reloads when schema.invalidated names its
// table.
const props = defineProps<{ tab: TabOf<StructurePayload> }>();
const feature = useFeature();
const t = useT();
const staged = useStagedStore();
const connections = useConnectionsStore();

const ref = computed(() => (props.tab.payload.mode === 'edit' ? plain(props.tab.payload.ref) : null));
const structure = shallowRef<TableStructure | null>(null);
const ddl = shallowRef('');
const error = shallowRef<SuiteError | null>(null);
const section = shallowRef('columns');
const types = shallowRef<DataTypeSpec[]>([]);
const editor = shallowRef<StagedEditor | null>(null);
/** The table changed elsewhere while edits were staged: they stay until the user discards them. */
const stale = shallowRef(false);

const editable = computed(() => ref.value !== null && isRelation(ref.value));
// WP 5.5: an engine that takes only some changes (ClickHouse) lists them; a section none of whose changes it lists,
// and Triggers on an engine without triggers, isn't shown.
const capabilities = computed(() => feature.context.get('connection.capabilities'));
const limits = computed(() => structureLimits(capabilities.value));
const SECTION_CHANGES = {
  indexes: ['addIndex', 'dropIndex'],
  foreignKeys: ['addForeignKey', 'dropForeignKey'],
  constraints: ['addCheck', 'dropCheck', 'addUnique', 'dropUnique'],
} as const satisfies Record<string, readonly TableChange['kind'][]>;
const shown = (id: string): boolean => {
  if (id === 'triggers') return capabilities.value?.objectKinds.includes('trigger') ?? true;
  const kinds = SECTION_CHANGES[id as keyof typeof SECTION_CHANGES] as
    readonly TableChange['kind'][] | undefined;
  return !kinds || kinds.some((kind) => limits.value.change(kind));
};
const sections = computed(() =>
  editable.value
    ? ['columns', 'indexes', 'foreignKeys', 'constraints', 'triggers', 'ddl', 'info'].filter(shown)
    : ['columns', 'ddl', 'info'],
);
const changes = computed(() => editor.value?.changes.value ?? []);
// UI clarity: why Discard all and Review are disabled, or null when they aren't.
const discardBlocked = computed(() =>
  changes.value.length === 0 && !stale.value ? t('structure.toolbar.discardNone') : null,
);
const reviewBlocked = computed(() => (changes.value.length === 0 ? t('structure.toolbar.reviewNone') : null));
const reviewing = shallowRef(false);
/** "Change the structure…" was chosen; staged changes (or a stale table) keep the editor open too. */
const editing = shallowRef(false);
const showEditor = computed(
  () => editor.value !== null && (editing.value || changes.value.length > 0 || stale.value),
);
const connection = computed(() => (ref.value ? connections.byId(ref.value.connectionId) : undefined));
const database = computed(() => connection.value?.name ?? ref.value?.database ?? '');
const canShowEr = computed(() => editable.value && feature.commands.exists('erDiagram.open'));

async function copyDdl(): Promise<void> {
  await feature.platform.clipboard.writeText(ddl.value);
  feature.toasts.show({ kind: 'success', title: t('structure.header.copied') });
}

function showEr(): void {
  if (ref.value) void feature.commands.execute('erDiagram.open', { ref: ref.value }).catch(() => undefined);
}
const operation = computed<StructureOperation | null>(() =>
  ref.value ? { kind: 'alterTable', ref: ref.value, changes: changes.value.map((c) => c.change) } : null,
);
/** After an apply the next load starts the editor over from the new structure. */
let resetOnLoad = false;

let loads = 0;
async function load(): Promise<void> {
  const target = ref.value;
  if (!target) return;
  const mine = ++loads;
  try {
    const [table, definition] = await Promise.all([
      feature.core.schema.table({ ref: target }),
      feature.core.schema.ddl({ ref: target }).catch(() => ({ sql: '' })),
    ]);
    if (mine !== loads) return;
    structure.value = table;
    ddl.value = definition.sql;
    error.value = null;
    if (!editable.value) return;
    if (!editor.value) {
      const capabilities = feature.context.get('connection.capabilities');
      editor.value = createStagedEditor(table, { columnReorder: capabilities?.columnReorder ?? false });
      staged.set(props.tab.id, editor.value);
    } else if (resetOnLoad || editor.value.changes.value.length === 0) {
      resetOnLoad = false;
      stale.value = false;
      editor.value.reset(table);
    } else stale.value = true;
  } catch (cause) {
    if (mine !== loads) return;
    error.value = isSuiteError(cause)
      ? cause
      : { code: 'INTERNAL', message: String(cause), retryable: false };
  }
}

async function loadTypes(): Promise<void> {
  const target = ref.value;
  if (!target || !editable.value) return;
  types.value = await feature.core.schema
    .types({ connectionId: target.connectionId, database: target.database })
    .catch(() => []);
}

function applied(executed: number): void {
  reviewing.value = false;
  editing.value = false;
  feature.toasts.show({
    kind: 'success',
    title:
      executed === 1
        ? t('structure.review.appliedOne', { name: ref.value?.name ?? '' })
        : t('structure.review.applied', { count: executed, name: ref.value?.name ?? '' }),
  });
  resetOnLoad = true;
  void load();
}

/** Part of a failed apply may have run: start over from what the table is now. */
function failed(executed: number | null): void {
  if (executed === 0) return;
  resetOnLoad = true;
  void load();
}

async function discardAll(): Promise<void> {
  // Staged changes go for good: ask first (UI clarity audit item 16). With none, this only reloads a changed table.
  const count = changes.value.length;
  if (
    count > 0 &&
    !(await feature.dialogs.confirm({
      title: t('structure.discard.title', { count }),
      message: t('structure.discard.message'),
      confirmLabel: t('structure.discard.confirm', { count }),
      destructive: true,
    }))
  )
    return;
  editor.value?.discardAll();
  if (stale.value && structure.value) editor.value?.reset(structure.value);
  stale.value = false;
  editing.value = false;
}

/** Whether a schema.invalidated event can have changed this tab's table. */
function affects(event: EventPayload<'schema.invalidated'>): boolean {
  const target = ref.value;
  if (!target || event.connectionId !== target.connectionId) return false;
  if (event.ref)
    return (
      event.ref.name === target.name &&
      (event.ref.schema ?? null) === (target.schema ?? null) &&
      (event.ref.database === null || target.database === null || event.ref.database === target.database)
    );
  if (event.database !== null && target.database !== null && event.database !== target.database) return false;
  return event.schema === null || target.schema === null || event.schema === target.schema;
}

let unsubscribe: (() => void) | null = null;
onMounted(() => {
  unsubscribe = feature.core.on('schema.invalidated', (event) => {
    if (affects(event)) void load();
  });
  void load();
  void loadTypes();
});
onBeforeUnmount(() => unsubscribe?.());

// The tab's object changed (a rename moved it to the new name): start over with the new object.
watch(
  () => JSON.stringify(ref.value),
  (next, previous) => {
    if (next === previous) return;
    editor.value = null;
    staged.dispose(props.tab.id);
    structure.value = null;
    error.value = null;
    stale.value = false;
    void load();
    void loadTypes();
  },
);
</script>

<template>
  <CreateTable v-if="tab.payload.mode === 'create'" :tab="{ ...tab, payload: tab.payload }" />
  <div v-else class="flex h-full min-h-0 flex-col" data-testid="structure.tab">
    <CommonPageHeader
      v-if="ref"
      :menu-label="t('structure.header.menu', { name: ref.name })"
      class="px-8 pt-7 pb-4"
      data-testid="structure.header"
    >
      <template #lead>
        <CommonIconTile :size="44"><Table2 aria-hidden="true" /></CommonIconTile>
      </template>
      <template #title>
        <span translate="no" data-testid="structure.header.title">{{ ref.name }}</span>
      </template>
      <template #status>
        <div class="flex flex-col gap-2" data-testid="structure.header.status">
          <div class="flex flex-wrap items-center gap-2">
            <CommonChip translate="no" data-testid="structure.header.database">{{ database }}</CommonChip>
            <template v-if="structure">
              <CommonChip data-testid="structure.header.columns">{{
                t('structure.header.columns', { count: structure.columns.length }, structure.columns.length)
              }}</CommonChip>
              <CommonChip v-if="editable" data-testid="structure.header.indexes">{{
                t('structure.header.indexes', { count: structure.indexes.length }, structure.indexes.length)
              }}</CommonChip>
            </template>
            <EnvironmentBadge
              v-if="connection"
              :environment="connection.environment"
              :color="connection.color"
            />
          </div>
          <CommonStatusLine v-if="changes.length > 0" tone="warning" data-testid="structure.header.staged">
            {{ t('structure.header.staged') }}
          </CommonStatusLine>
        </div>
      </template>
      <template #actions>
        <template v-if="showEditor">
          <CommonButton
            v-if="changes.length === 0 && !stale"
            variant="secondary"
            data-testid="structure.toolbar.done"
            @click="editing = false"
          >
            {{ t('structure.header.done') }}
          </CommonButton>
          <template v-else>
            <CommonButton
              variant="secondary"
              :disabled-reason="discardBlocked"
              data-testid="structure.toolbar.discard"
              @click="discardAll"
            >
              {{ t('structure.header.undo') }}
            </CommonButton>
            <CommonButton
              :disabled-reason="reviewBlocked"
              data-testid="structure.toolbar.review"
              @click="reviewing = true"
            >
              {{
                changes.length === 1
                  ? t('structure.toolbar.reviewOne')
                  : t('structure.toolbar.review', { count: changes.length })
              }}
            </CommonButton>
          </template>
        </template>
        <CommonButton
          v-else-if="editor"
          variant="secondary"
          data-testid="structure.edit"
          @click="editing = true"
        >
          {{ t('structure.header.change') }}
        </CommonButton>
      </template>
      <template v-if="structure" #menu>
        <CommonDropdownMenuItem data-testid="structure.header.copyDdl" @select="copyDdl">
          {{ t('structure.header.copyDdl') }}
        </CommonDropdownMenuItem>
        <CommonDropdownMenuItem v-if="canShowEr" data-testid="structure.header.showEr" @select="showEr">
          {{ t('structure.header.showEr') }}
        </CommonDropdownMenuItem>
      </template>
    </CommonPageHeader>
    <div v-if="ref && editable" class="px-8 pb-3">
      <TableViewSwitch current="structure" :table-ref="ref" test-id-prefix="structure.header" />
    </div>
    <div v-if="error" class="px-8 py-2">
      <p class="mb-2 text-sm">{{ t('structure.tab.loadFailed', { name: ref?.name ?? '' }) }}</p>
      <ErrorBlock :error="error" />
    </div>
    <div v-else-if="!structure" class="text-text-2 flex items-center gap-2 px-8 py-2 text-sm">
      <CommonSpinner /> {{ t('structure.tab.loading') }}
    </div>
    <template v-else>
      <span class="hidden" data-testid="structure.loaded" :data-ref="structure.ref.name" />
      <div v-if="!showEditor" class="min-h-0 flex-1 overflow-auto px-8 pt-1 pb-6">
        <StructureOverview :structure="structure" :ddl="ddl" :relation="editable" />
      </div>
      <CommonTabs v-else v-model="section" class="flex min-h-0 flex-1 flex-col">
        <CommonNotice v-if="stale" tone="needsYou" class="mx-8 mb-2" data-testid="structure.stale">
          {{ t('structure.tab.stale') }}
        </CommonNotice>
        <CommonTabsList class="mx-8 self-start" data-testid="structure.toolbar">
          <CommonTabsTrigger
            v-for="id in sections"
            :key="id"
            :value="id"
            :data-testid="`structure.section.${id}`"
          >
            {{ t(`structure.section.${id}`) }}
          </CommonTabsTrigger>
        </CommonTabsList>
        <div class="min-h-0 flex-1 overflow-auto px-6 py-2">
          <CommonTabsContent value="columns">
            <ColumnsSection :structure="structure" :editor="editor" :types="types" :limits="limits" />
          </CommonTabsContent>
          <CommonTabsContent value="indexes">
            <IndexesSection :structure="structure" :editor="editor" />
          </CommonTabsContent>
          <CommonTabsContent value="foreignKeys">
            <ForeignKeysSection :structure="structure" :editor="editor" />
          </CommonTabsContent>
          <CommonTabsContent value="constraints">
            <ConstraintsSection :structure="structure" :editor="editor" />
          </CommonTabsContent>
          <CommonTabsContent value="triggers"><TriggersSection :structure="structure" /></CommonTabsContent>
          <CommonTabsContent value="ddl"><DdlSection :sql="ddl" /></CommonTabsContent>
          <CommonTabsContent value="info"
            ><InfoSection :structure="structure" :editor="editor"
          /></CommonTabsContent>
        </div>
      </CommonTabs>
      <ReviewDialog
        v-if="reviewing && operation && ref"
        :op="operation"
        :target="{ connectionId: ref.connectionId, database: ref.database }"
        :title="t('structure.review.title', { name: ref.name })"
        :destructive="changes.some((c) => c.change.kind.startsWith('drop'))"
        @close="reviewing = false"
        @applied="applied"
        @failed="failed"
      />
      <section
        v-if="changes.length > 0"
        class="border-line max-h-48 overflow-auto border-t px-3 py-2"
        :aria-label="t('structure.pending.title')"
        data-testid="structure.pending"
      >
        <h3 class="text-text-3 mb-1 text-sm font-medium">
          {{ t('structure.pending.heading', { count: changes.length }) }}
        </h3>
        <ol class="flex flex-col gap-0.5 text-sm">
          <li
            v-for="(staged_, i) in changes"
            :key="`${staged_.id}-${staged_.change.kind}`"
            class="flex items-center gap-2"
            data-testid="structure.pending.item"
            :data-change-id="staged_.id"
            :data-change-kind="staged_.change.kind"
          >
            <CommonButton
              size="icon-xs"
              variant="ghost"
              :aria-label="t('structure.pending.undo', { change: describeChange(staged_.change, t) })"
              :title="t('structure.pending.undo', { change: describeChange(staged_.change, t) })"
              :data-testid="`structure.pending.undo.${i}`"
              @click="editor?.undo(staged_.id)"
            >
              <Undo2 class="size-3.5" />
            </CommonButton>
            <span class="font-mono text-xs">{{ describeChange(staged_.change, t) }}</span>
          </li>
        </ol>
      </section>
    </template>
  </div>
</template>
