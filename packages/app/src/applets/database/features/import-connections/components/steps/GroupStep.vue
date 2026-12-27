<script setup lang="ts">
import type { ConnectionGroup } from '@suite/contracts';
import { CommonLabel, CommonNativeSelect, CommonNativeSelectOption } from '@suite/ui-kit';
import { computed } from 'vue';

import type { ImportWizard } from '#app/applets/database/features/import-connections/composables/use-import-wizard';
import { useWizardT } from '#app/applets/database/features/import-connections/composables/wizard-host';

// Step 4: the target group: a new group named after the source (the default), or an existing one.
const props = defineProps<{ wizard: ImportWizard; sourceName: string; groups: readonly ConnectionGroup[] }>();
const t = useWizardT();

const NEW_GROUP = '';

/** Existing groups in tree order, indented by depth. */
const options = computed(() => {
  const out: { id: string; label: string }[] = [];
  const visit = (parentId: string | null, depth: number): void => {
    for (const group of props.groups
      .filter((g) => g.parentId === parentId)
      .sort((a, b) => a.order - b.order)) {
      out.push({ id: group.id, label: `${'  '.repeat(depth)}${group.name}` });
      visit(group.id, depth + 1);
    }
  };
  visit(null, 0);
  return out;
});

const value = computed({
  get: () => props.wizard.groupId.value ?? NEW_GROUP,
  set: (id: string) => props.wizard.setGroup(id === NEW_GROUP ? null : id),
});
</script>

<template>
  <div class="flex flex-col gap-2 text-sm" data-testid="import-connections.group">
    <CommonLabel for="import-group">{{ t('import-connections.group.label') }}</CommonLabel>
    <CommonNativeSelect
      id="import-group"
      v-model="value"
      size="form"
      class="w-full"
      data-testid="import-connections.group.select"
    >
      <CommonNativeSelectOption :value="NEW_GROUP">
        {{ t('import-connections.group.new', { source: sourceName }) }}
      </CommonNativeSelectOption>
      <CommonNativeSelectOption v-for="option in options" :key="option.id" :value="option.id">
        {{ option.label }}
      </CommonNativeSelectOption>
    </CommonNativeSelect>
    <p class="text-muted-foreground">{{ t('import-connections.group.folders', { source: sourceName }) }}</p>
  </div>
</template>
