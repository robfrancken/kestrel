<script setup lang="ts">
import type { ObjectRef, StructureOperation } from '@suite/contracts';
import { CommonInput, CommonLabel } from '@suite/ui-kit';
import { computed, shallowRef } from 'vue';

import { useFeature, useT } from '#app/applets/database/features/structure/composables/context';
import { plain, sameObject, type StructurePayload } from '#app/applets/database/features/structure/types';
import ReviewDialog from '../ReviewDialog.vue';
import {
  objectTitle,
  type ConnectionLabel,
} from '#app/applets/database/features/structure/composables/labels';

// Rename (WP 2.4 item 5). An open structure tab of the object follows it to its new name.
const props = defineProps<{ target: ObjectRef; connection: ConnectionLabel }>();
const emit = defineEmits<{ close: [] }>();
const feature = useFeature();
const t = useT();

const name = shallowRef(props.target.name);
const newName = computed(() => name.value.trim());
// UI clarity: why Rename is disabled, or null when it isn't.
const blocked = computed(() => {
  if (newName.value === '') return t('structure.rename.blocked.empty');
  if (newName.value === props.target.name) return t('structure.rename.blocked.same');
  return null;
});
const op = computed<StructureOperation>(() => ({
  kind: 'renameObject',
  ref: plain(props.target),
  newName: newName.value,
}));

function applied(): void {
  const renamed = { ...plain(props.target), name: newName.value };
  feature.toasts.show({
    kind: 'success',
    title: t('structure.rename.done', { name: props.target.name, newName: newName.value }),
  });
  const open = feature.tabs.find(
    (tab) =>
      tab.type === 'structure' &&
      (tab.payload as { mode: string }).mode === 'edit' &&
      sameObject((tab.payload as { ref: ObjectRef }).ref, props.target),
  );
  if (open) {
    const payload: StructurePayload = { mode: 'edit', ref: renamed };
    feature.tabs.update(open.id, { title: renamed.name, payload });
  }
  emit('close');
}
</script>

<template>
  <ReviewDialog
    :op="op"
    :target="{ connectionId: target.connectionId, database: target.database }"
    :title="t('structure.rename.title', { ...objectTitle(t, target), ...connection })"
    :confirm-label="t('structure.rename.confirm')"
    :blocked="blocked"
    @close="emit('close')"
    @applied="applied"
  >
    <div class="grid gap-1.5">
      <CommonLabel for="structure-rename-name">{{ t('structure.rename.label') }}</CommonLabel>
      <CommonInput
        id="structure-rename-name"
        v-model="name"
        class="font-mono"
        data-testid="structure.rename.name"
      />
    </div>
  </ReviewDialog>
</template>
