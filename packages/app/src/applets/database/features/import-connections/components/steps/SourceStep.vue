<script setup lang="ts">
import type { ExternalSource } from '@suite/contracts';
import { CommonButton } from '@suite/ui-kit';

import type {
  DetectedSource,
  ImportWizard,
} from '#app/applets/database/features/import-connections/composables/use-import-wizard';
import { useWizardT } from '#app/applets/database/features/import-connections/composables/wizard-host';

// Step 1: the detected sources with their counts, and "Choose file…" for a non-default location.
defineProps<{ wizard: ImportWizard }>();
const emit = defineEmits<{ choose: [source: ExternalSource]; chooseFile: [source: ExternalSource] }>();
const t = useWizardT();

function status(found: DetectedSource): string {
  if (!found.found) return t('import-connections.source.notFound');
  if (found.count === null) return t('import-connections.source.unreadable');
  if (found.count === 0) return t('import-connections.source.countNone');
  if (found.count === 1) return t('import-connections.source.countOne');
  return t('import-connections.source.countMany', { count: found.count });
}
</script>

<template>
  <div class="flex flex-col gap-3" data-testid="import-connections.sources">
    <p class="text-muted-foreground text-sm">{{ t('import-connections.source.intro') }}</p>
    <ul class="flex flex-col gap-2">
      <li v-for="found in wizard.sources.value" :key="found.source" class="flex items-center gap-2">
        <CommonButton
          variant="outline"
          class="flex-1 justify-between"
          :disabled="!found.found"
          :data-testid="`import-connections.source.${found.source}`"
          @click="emit('choose', found.source)"
        >
          <span class="font-medium">{{ t(`import-connections.sources.${found.source}`) }}</span>
          <span class="text-muted-foreground">{{ status(found) }}</span>
        </CommonButton>
        <CommonButton
          variant="ghost"
          :data-testid="`import-connections.chooseFile.${found.source}`"
          @click="emit('chooseFile', found.source)"
        >
          {{ t('import-connections.source.chooseFile') }}
        </CommonButton>
      </li>
    </ul>
  </div>
</template>
