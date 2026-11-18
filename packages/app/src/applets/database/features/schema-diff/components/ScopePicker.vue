<script setup lang="ts">
import type { EngineId, SchemaInfo } from '@suite/contracts';
import { CommonLabel, CommonNativeSelect, CommonNativeSelectOption } from '@suite/ui-kit';
import { computed, shallowRef, useId, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { useConnectionsStore } from '#app/shell/stores/connections';
import { useCore } from '#app/shell/use-shell';
import { openQuietly, sourceCandidates } from '../composables/scopes';
import type { ScopeChoice } from '../types';

// One side's picker (WP 5.12 §2.7): a connection of the target's engine family (the target's own is fixed), then its
// database where the engine has several and its schema where it has schemas. A closed source connection is opened
// for its lists without leaving the target's tab set. "Default" is the connection's own database or schema.
const props = defineProps<{
  side: 'source' | 'target';
  modelValue: ScopeChoice;
  engine: EngineId;
  fixed?: boolean;
}>();
const emit = defineEmits<{ 'update:modelValue': [ScopeChoice] }>();
const { t } = useI18n();
const core = useCore();
const connections = useConnectionsStore();

const sideLabel = computed(() => t(`schemaDiff.picker.${props.side}`));
// UI clarity: why the connection can't be changed, or null when it can.
const fixedReason = computed(() => (props.fixed ? t('schemaDiff.picker.fixed') : null));
const candidates = computed(() => {
  const own = connections.byId(props.modelValue.connectionId);
  if (props.fixed) return own ? [own] : [];
  return sourceCandidates(connections.connections, props.engine);
});
const info = computed(() => connections.infos[props.modelValue.connectionId] ?? null);
const databases = shallowRef<string[]>([]);
const schemas = shallowRef<SchemaInfo[]>([]);
/** Per picker, so two diff tabs on screen (WP 5.14) never share an id. */
const uid = useId();
const id = (part: string) => `${uid}-${props.side}-${part}`;

async function load(): Promise<void> {
  const { connectionId, database } = props.modelValue;
  try {
    await openQuietly(core, connectionId);
    const capabilities = connections.infos[connectionId]?.capabilities;
    databases.value = capabilities?.multipleDatabases ? await core.schema.databases({ connectionId }) : [];
    schemas.value = capabilities?.schemas
      ? (await core.schema.schemas({ connectionId, database })).filter((s) => !s.isSystem)
      : [];
  } catch {
    // The connection didn't open: the lists stay empty, and Compare reports why.
    databases.value = [];
    schemas.value = [];
  }
}
watch(
  () => [props.modelValue.connectionId, props.modelValue.database],
  () => void load(),
  { immediate: true },
);

const nullable = (value: unknown): string | null =>
  typeof value === 'string' && value !== '' ? value : null;
const pick = (patch: Partial<ScopeChoice>) => emit('update:modelValue', { ...props.modelValue, ...patch });
// The selects bind these: "" is the connection's default database or schema.
const connectionId = computed({
  get: () => props.modelValue.connectionId,
  set: (value: unknown) => pick({ connectionId: String(value), database: null, schema: null }),
});
const database = computed({
  get: () => props.modelValue.database ?? '',
  set: (value: unknown) => pick({ database: nullable(value), schema: null }),
});
const schema = computed({
  get: () => props.modelValue.schema ?? '',
  set: (value: unknown) => pick({ schema: nullable(value) }),
});
</script>

<template>
  <fieldset class="flex min-w-0 items-end gap-1.5" :data-testid="`schemaDiff.${side}`">
    <legend class="sr-only">{{ sideLabel }}</legend>
    <!-- A disabled select gets no pointer events: the wrapper carries the reason's tooltip. -->
    <div
      class="grid gap-0.5"
      :title="fixedReason ?? undefined"
      :data-testid="`schemaDiff.${side}.connection.reason`"
    >
      <CommonLabel :for="id('connection')" class="text-text-2 text-xs">{{ sideLabel }}</CommonLabel>
      <CommonNativeSelect
        :id="id('connection')"
        v-model="connectionId"
        :disabled="fixedReason !== null"
        :aria-label="t('schemaDiff.picker.connection', { side: sideLabel })"
        class="h-7 py-0 max-w-48 text-sm"
        :data-testid="`schemaDiff.${side}.connection`"
      >
        <CommonNativeSelectOption v-for="c in candidates" :key="c.id" :value="c.id">{{
          c.name
        }}</CommonNativeSelectOption>
      </CommonNativeSelect>
    </div>
    <CommonNativeSelect
      v-if="info?.capabilities.multipleDatabases"
      v-model="database"
      :aria-label="t('schemaDiff.picker.database', { side: sideLabel })"
      class="h-7 py-0 max-w-40 text-sm"
      :data-testid="`schemaDiff.${side}.database`"
    >
      <CommonNativeSelectOption value="">{{ t('schemaDiff.picker.default') }}</CommonNativeSelectOption>
      <CommonNativeSelectOption v-for="d in databases" :key="d" :value="d">{{ d }}</CommonNativeSelectOption>
    </CommonNativeSelect>
    <CommonNativeSelect
      v-if="info?.capabilities.schemas"
      v-model="schema"
      :aria-label="t('schemaDiff.picker.schema', { side: sideLabel })"
      class="h-7 py-0 max-w-40 text-sm"
      :data-testid="`schemaDiff.${side}.schema`"
    >
      <CommonNativeSelectOption value="">{{ t('schemaDiff.picker.default') }}</CommonNativeSelectOption>
      <CommonNativeSelectOption v-for="s in schemas" :key="s.name" :value="s.name">{{
        s.name
      }}</CommonNativeSelectOption>
    </CommonNativeSelect>
  </fieldset>
</template>
