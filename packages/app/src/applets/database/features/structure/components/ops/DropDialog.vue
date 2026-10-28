<script setup lang="ts">
import type { EngineId, ObjectRef, StructureOperation } from '@suite/contracts';
import { CommonCheckbox, CommonLabel } from '@suite/ui-kit';
import { computed, shallowRef } from 'vue';

import { useFeature, useT } from '#app/applets/database/features/structure/composables/context';
import { plain, sameObject } from '#app/applets/database/features/structure/types';
import ReviewDialog from '../ReviewDialog.vue';
import type { ConnectionLabel } from '#app/applets/database/features/structure/composables/labels';
import { objectTitle } from '#app/applets/database/features/structure/composables/labels';

// Drop (WP 2.4 item 5): any object, schema or database, through dropObject; "cascade" where the engine has it.
// The title names the object and the connection (spec 03 §8); production asks for the typed name on apply.
const props = defineProps<{ target: ObjectRef; connection: ConnectionLabel; engine: EngineId | null }>();
const emit = defineEmits<{ close: [] }>();
const feature = useFeature();
const t = useT();

/** Engines with DROP … CASCADE (WP 5.6: CockroachDB and Amazon Redshift have it too). */
const CASCADE_ENGINES: ReadonlySet<EngineId> = new Set(['postgres', 'cockroachdb', 'redshift']);
const cascade = shallowRef(false);
const supportsCascade = computed(() => props.engine !== null && CASCADE_ENGINES.has(props.engine));
const op = computed<StructureOperation>(() => ({
  kind: 'dropObject',
  ref: plain(props.target),
  cascade: cascade.value,
}));
const where = computed(() => ({
  connectionId: props.target.connectionId,
  database: props.target.kind === 'database' ? null : props.target.database,
}));

async function applied(): Promise<void> {
  feature.toasts.show({ kind: 'success', title: t('structure.drop.done', objectTitle(t, props.target)) });
  const open = feature.tabs.find(
    (tab) =>
      tab.type === 'structure' &&
      (tab.payload as { mode: string }).mode === 'edit' &&
      sameObject((tab.payload as { ref: ObjectRef }).ref, props.target),
  );
  emit('close');
  if (open) await feature.tabs.close(open.id);
}
</script>

<template>
  <ReviewDialog
    :op="op"
    :target="where"
    :title="t('structure.drop.title', { ...objectTitle(t, target), ...connection })"
    :confirm-label="t('structure.drop.confirm', objectTitle(t, target))"
    destructive
    @close="emit('close')"
    @applied="applied"
  >
    <div v-if="supportsCascade" class="flex items-center gap-2">
      <CommonCheckbox
        id="structure-drop-cascade"
        :model-value="cascade"
        data-testid="structure.drop.cascade"
        @update:model-value="(on) => (cascade = on === true)"
      />
      <CommonLabel for="structure-drop-cascade">{{ t('structure.drop.cascade') }}</CommonLabel>
    </div>
  </ReviewDialog>
</template>
