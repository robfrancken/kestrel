<script setup lang="ts">
import type { StructureOperation } from '@suite/contracts';
import { CommonInput, CommonLabel } from '@suite/ui-kit';
import { computed, shallowRef } from 'vue';

import { useFeature, useT } from '#app/applets/database/features/structure/composables/context';
import ReviewDialog from '../ReviewDialog.vue';
import type { ConnectionLabel } from '#app/applets/database/features/structure/composables/labels';

// Create schema (WP 2.4 item 5), on engines with schemas.
const props = defineProps<{ connectionId: string; database: string | null; connection: ConnectionLabel }>();
const emit = defineEmits<{ close: [] }>();
const feature = useFeature();
const t = useT();

const name = shallowRef('');
const op = computed<StructureOperation>(() => ({
  kind: 'createSchema',
  database: props.database,
  name: name.value.trim(),
}));

function applied(): void {
  feature.toasts.show({
    kind: 'success',
    title: t('structure.createSchema.done', { name: name.value.trim() }),
  });
  emit('close');
}
</script>

<template>
  <ReviewDialog
    :op="op"
    :target="{ connectionId, database }"
    :title="t('structure.createSchema.title', { database: database ?? '', ...connection })"
    :confirm-label="t('structure.createSchema.confirm')"
    :blocked="name.trim() === '' ? t('structure.createSchema.blocked') : null"
    @close="emit('close')"
    @applied="applied"
  >
    <div class="grid gap-1.5">
      <CommonLabel for="structure-schema-name">{{ t('structure.createSchema.label') }}</CommonLabel>
      <CommonInput
        id="structure-schema-name"
        v-model="name"
        class="font-mono"
        data-testid="structure.createSchema.name"
      />
    </div>
  </ReviewDialog>
</template>
