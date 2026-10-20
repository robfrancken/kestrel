<script setup lang="ts">
import type { DetectedExternalSource, ExternalSource } from '@suite/contracts';
import { CommonButton } from '@suite/ui-kit';

import type { ImportWizard } from '#app/applets/database/features/import-connections/composables/use-import-wizard';
import { useWizardT } from '#app/applets/database/features/import-connections/composables/wizard-host';

// Step 1: the detected sources with their counts, and "Choose file…" for a non-default location. A source kept where
// the system asks before another app reads it is read only from a file the user chooses, so its one button is
// "Import from <app>…", with where the app usually keeps the file (ROB-130).
defineProps<{ wizard: ImportWizard }>();
const emit = defineEmits<{ choose: [source: ExternalSource]; chooseFile: [source: ExternalSource] }>();
const t = useWizardT();

const name = (source: ExternalSource): string => t(`import-connections.sources.${source}`);

function status(found: DetectedExternalSource): string {
  if (found.status === 'notFound') return t('import-connections.source.notFound');
  if (found.status === 'unavailable') return found.reason ?? t('import-connections.source.unreadable');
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
      <li v-for="found in wizard.sources.value" :key="found.source" class="flex flex-wrap items-center gap-2">
        <CommonButton
          v-if="found.status === 'chooseFile'"
          variant="outline"
          class="flex-1 justify-start"
          :data-testid="`import-connections.source.${found.source}`"
          @click="emit('chooseFile', found.source)"
        >
          <span class="font-medium">{{
            t('import-connections.source.importFrom', { source: name(found.source) })
          }}</span>
        </CommonButton>
        <template v-else>
          <CommonButton
            variant="outline"
            class="min-w-0 flex-1 justify-between"
            :disabled="!found.found"
            :data-testid="`import-connections.source.${found.source}`"
            @click="emit('choose', found.source)"
          >
            <span class="font-medium">{{ name(found.source) }}</span>
            <span class="text-muted-foreground truncate">{{ status(found) }}</span>
          </CommonButton>
          <CommonButton
            variant="ghost"
            :data-testid="`import-connections.chooseFile.${found.source}`"
            @click="emit('chooseFile', found.source)"
          >
            {{ t('import-connections.source.chooseFile') }}
          </CommonButton>
        </template>
        <p
          v-if="found.status === 'chooseFile' && found.path !== null"
          class="text-muted-foreground basis-full px-1 text-xs break-all"
          :data-testid="`import-connections.source.${found.source}.hint`"
        >
          {{ t('import-connections.source.usualPath', { source: name(found.source), path: found.path }) }}
        </p>
      </li>
    </ul>
  </div>
</template>
