<script setup lang="ts">
import type { EngineId, ObjectRef, StructureOperation } from '@suite/contracts';
import { CommonCheckbox, CommonLabel } from '@suite/ui-kit';
import { computed, shallowRef } from 'vue';

import { useFeature, useT } from '#app/applets/database/features/structure/composables/context';
import { plain } from '#app/applets/database/features/structure/types';
import ReviewDialog from '../ReviewDialog.vue';
import {
  objectTitle,
  qualifiedName,
  type ConnectionLabel,
} from '#app/applets/database/features/structure/composables/labels';

// Truncate (WP 2.4 item 5): every row goes; "restart identity" and "cascade" where the engine has them.
const props = defineProps<{ target: ObjectRef; connection: ConnectionLabel; engine: EngineId | null }>();
const emit = defineEmits<{ close: [] }>();
const feature = useFeature();
const t = useT();

const restartIdentity = shallowRef(false);
const cascade = shallowRef(false);
const postgres = computed(() => props.engine === 'postgres');
const op = computed<StructureOperation>(() => ({
  kind: 'truncateTable',
  ref: plain(props.target),
  restartIdentity: restartIdentity.value,
  cascade: cascade.value,
}));

function applied(): void {
  feature.toasts.show({ kind: 'success', title: t('structure.truncate.done', { name: props.target.name }) });
  emit('close');
}
</script>

<template>
  <ReviewDialog
    :op="op"
    :target="{ connectionId: target.connectionId, database: target.database }"
    :title="
      t('structure.truncate.title', { ...objectTitle(t, target), name: qualifiedName(target), ...connection })
    "
    :confirm-label="t('structure.truncate.confirm')"
    destructive
    @close="emit('close')"
    @applied="applied"
  >
    <div v-if="postgres" class="flex flex-col gap-2">
      <div class="flex items-center gap-2">
        <CommonCheckbox
          id="structure-truncate-restart"
          :model-value="restartIdentity"
          data-testid="structure.truncate.restartIdentity"
          @update:model-value="(on) => (restartIdentity = on === true)"
        />
        <CommonLabel for="structure-truncate-restart">{{
          t('structure.truncate.restartIdentity')
        }}</CommonLabel>
      </div>
      <div class="flex items-center gap-2">
        <CommonCheckbox
          id="structure-truncate-cascade"
          :model-value="cascade"
          data-testid="structure.truncate.cascade"
          @update:model-value="(on) => (cascade = on === true)"
        />
        <CommonLabel for="structure-truncate-cascade">{{ t('structure.truncate.cascade') }}</CommonLabel>
      </div>
    </div>
  </ReviewDialog>
</template>
