<script setup lang="ts">
import type { EventPayload, FtError, TableStructure } from '@suite/contracts';
import { isFtError } from '@suite/contracts';
import {
  CommonSpinner,
  CommonTabs,
  CommonTabsContent,
  CommonTabsList,
  CommonTabsTrigger,
} from '@suite/ui-kit';
import { computed, onBeforeUnmount, onMounted, shallowRef } from 'vue';

import ErrorBlock from '../../../../../shared/components/ErrorBlock.vue';
import type { TabOf } from '../../../../../shell/types';
import { useFeature, useT } from '../composables/context';
import { isRelation, plain, type StructurePayload } from '../types';
import ColumnsSection from './sections/ColumnsSection.vue';
import ConstraintsSection from './sections/ConstraintsSection.vue';
import DdlSection from './sections/DdlSection.vue';
import ForeignKeysSection from './sections/ForeignKeysSection.vue';
import IndexesSection from './sections/IndexesSection.vue';
import InfoSection from './sections/InfoSection.vue';
import TriggersSection from './sections/TriggersSection.vue';

// The structure tab (WP 2.4 item 1): one sub-tab per section of schema.table, plus the DDL and Info. Views and
// materialized views show Columns, DDL and Info, read-only. The tab reloads when schema.invalidated names its table.
const props = defineProps<{ tab: TabOf<StructurePayload> }>();
const feature = useFeature();
const t = useT();

const ref = computed(() => (props.tab.payload.mode === 'edit' ? plain(props.tab.payload.ref) : null));
const structure = shallowRef<TableStructure | null>(null);
const ddl = shallowRef('');
const error = shallowRef<FtError | null>(null);
const section = shallowRef('columns');

const sections = computed(() =>
  ref.value && !isRelation(ref.value)
    ? ['columns', 'ddl', 'info']
    : ['columns', 'indexes', 'foreignKeys', 'constraints', 'triggers', 'ddl', 'info'],
);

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
  } catch (cause) {
    if (mine !== loads) return;
    error.value = isFtError(cause) ? cause : { code: 'INTERNAL', message: String(cause), retryable: false };
  }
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
});
onBeforeUnmount(() => unsubscribe?.());
</script>

<template>
  <div class="flex h-full min-h-0 flex-col" data-testid="structure.tab">
    <div v-if="error" class="p-4">
      <p class="mb-2 text-sm">{{ t('structure.tab.loadFailed', { name: ref?.name ?? '' }) }}</p>
      <ErrorBlock :error="error" />
    </div>
    <div v-else-if="!structure" class="text-muted-foreground flex items-center gap-2 p-4 text-sm">
      <CommonSpinner /> {{ t('structure.tab.loading') }}
    </div>
    <CommonTabs v-else v-model="section" class="flex min-h-0 flex-1 flex-col">
      <span class="hidden" data-testid="structure.loaded" :data-ref="structure.ref.name" />
      <CommonTabsList class="mx-2 mt-2 self-start">
        <CommonTabsTrigger
          v-for="id in sections"
          :key="id"
          :value="id"
          :data-testid="`structure.section.${id}`"
        >
          {{ t(`structure.section.${id}`) }}
        </CommonTabsTrigger>
      </CommonTabsList>
      <div class="min-h-0 flex-1 overflow-auto p-2">
        <CommonTabsContent value="columns"
          ><ColumnsSection :structure="structure" :editor="null"
        /></CommonTabsContent>
        <CommonTabsContent value="indexes"
          ><IndexesSection :structure="structure" :editor="null"
        /></CommonTabsContent>
        <CommonTabsContent value="foreignKeys"
          ><ForeignKeysSection :structure="structure" :editor="null"
        /></CommonTabsContent>
        <CommonTabsContent value="constraints"
          ><ConstraintsSection :structure="structure" :editor="null"
        /></CommonTabsContent>
        <CommonTabsContent value="triggers"><TriggersSection :structure="structure" /></CommonTabsContent>
        <CommonTabsContent value="ddl"><DdlSection :sql="ddl" /></CommonTabsContent>
        <CommonTabsContent value="info"><InfoSection :structure="structure" /></CommonTabsContent>
      </div>
    </CommonTabs>
  </div>
</template>
