<script setup lang="ts">
import type { EngineId, StructureOperation } from '@suite/contracts';
import { CommonInput, CommonLabel } from '@suite/ui-kit';
import { computed, reactive, shallowRef } from 'vue';

import { useFeature, useT } from '#app/applets/database/features/structure/composables/context';
import ReviewDialog from '../ReviewDialog.vue';
import type { ConnectionLabel } from '#app/applets/database/features/structure/composables/labels';

// Create database (WP 2.4 item 5), with the options the engine's dialect writes: encoding and collation on
// Postgres, character set and collation on MySQL and MariaDB.
const props = defineProps<{ connectionId: string; connection: ConnectionLabel; engine: EngineId | null }>();
const emit = defineEmits<{ close: [] }>();
const feature = useFeature();
const t = useT();

const FIELDS: Record<string, string[]> = {
  postgres: ['encoding', 'lc_collate'],
  mysql: ['charset', 'collate'],
  mariadb: ['charset', 'collate'],
};
const fields = computed(() => FIELDS[props.engine ?? ''] ?? []);
const name = shallowRef('');
const options = reactive<Record<string, string>>({});
const op = computed<StructureOperation>(() => ({
  kind: 'createDatabase',
  name: name.value.trim(),
  options: Object.fromEntries(
    fields.value.flatMap((key) => (options[key]?.trim() ? [[key, options[key].trim()]] : [])),
  ),
}));

function applied(): void {
  feature.toasts.show({
    kind: 'success',
    title: t('structure.createDatabase.done', { name: name.value.trim() }),
  });
  emit('close');
}
</script>

<template>
  <ReviewDialog
    :op="op"
    :target="{ connectionId, database: null }"
    :title="t('structure.createDatabase.title', { ...connection })"
    :confirm-label="t('structure.createDatabase.confirm')"
    :blocked="name.trim() === '' ? t('structure.createDatabase.blocked') : null"
    @close="emit('close')"
    @applied="applied"
  >
    <div class="grid grid-cols-[max-content_1fr] items-center gap-x-4 gap-y-2">
      <CommonLabel for="structure-database-name">{{ t('structure.createDatabase.label') }}</CommonLabel>
      <CommonInput
        id="structure-database-name"
        v-model="name"
        class="font-mono"
        data-testid="structure.createDatabase.name"
      />
      <template v-for="key in fields" :key="key">
        <CommonLabel :for="`structure-database-${key}`">{{
          t(`structure.createDatabase.option.${key}`)
        }}</CommonLabel>
        <CommonInput
          :id="`structure-database-${key}`"
          v-model="options[key]"
          class="font-mono"
          :data-testid="`structure.createDatabase.${key === 'lc_collate' ? 'collation' : key}`"
        />
      </template>
    </div>
  </ReviewDialog>
</template>
