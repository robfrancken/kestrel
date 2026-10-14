<script setup lang="ts">
import { computed } from 'vue';

import type { ImportWizard } from '#app/applets/database/features/import-connections/composables/use-import-wizard';
import { useWizardT } from '#app/applets/database/features/import-connections/composables/wizard-host';

// Step 5: what was imported, what was skipped and why, and which connections will ask for a password.
const props = defineProps<{ wizard: ImportWizard }>();
const t = useWizardT();
const summary = computed(() => props.wizard.summary.value);
const headline = computed(() => {
  const count = summary.value?.imported.length ?? 0;
  if (count === 0) return t('import-connections.summary.importedNone');
  if (count === 1) return t('import-connections.summary.importedOne');
  return t('import-connections.summary.importedMany', { count });
});
</script>

<template>
  <div v-if="summary" class="flex flex-col gap-3 text-sm" data-testid="import-connections.summary">
    <section data-testid="import-connections.summary.imported">
      <p class="font-medium">
        {{ headline }}
      </p>
      <ul class="text-muted-foreground list-disc pl-5">
        <li v-for="item in summary.imported" :key="item.id">{{ item.name }}</li>
      </ul>
    </section>
    <section v-if="summary.skipped.length > 0" data-testid="import-connections.summary.skipped">
      <p class="font-medium">{{ t('import-connections.summary.skipped') }}</p>
      <ul class="text-muted-foreground list-disc pl-5">
        <li v-for="(item, i) in summary.skipped" :key="i">
          {{ t('import-connections.summary.skippedItem', { name: item.name, reason: item.reason }) }}
        </li>
      </ul>
    </section>
    <section v-if="summary.needPassword.length > 0" data-testid="import-connections.summary.needPassword">
      <p class="font-medium">{{ t('import-connections.summary.needPassword') }}</p>
      <ul class="text-muted-foreground list-disc pl-5">
        <li v-for="(name, i) in summary.needPassword" :key="i">{{ name }}</li>
      </ul>
    </section>
  </div>
</template>
