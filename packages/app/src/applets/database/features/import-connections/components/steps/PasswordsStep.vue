<script setup lang="ts">
import { CommonLabel, CommonSwitch } from '@suite/ui-kit';

import type { ImportWizard } from '#app/applets/database/features/import-connections/composables/use-import-wizard';
import { useWizardT } from '#app/applets/database/features/import-connections/composables/wizard-host';

// Step 3: "Also import saved passwords", offered only where the source stores them readably, with what it means.
defineProps<{ wizard: ImportWizard; sourceName: string }>();
const t = useWizardT();
</script>

<template>
  <div class="flex flex-col gap-3 text-sm" data-testid="import-connections.passwords">
    <template v-if="wizard.canImportPasswords.value">
      <div class="flex items-center gap-2">
        <CommonSwitch
          id="import-passwords"
          :model-value="wizard.includePasswords.value"
          data-testid="import-connections.passwords.toggle"
          @update:model-value="(on: boolean) => wizard.setIncludePasswords(on)"
        />
        <CommonLabel for="import-passwords">{{ t('import-connections.passwords.toggle') }}</CommonLabel>
      </div>
      <p class="text-muted-foreground">
        {{
          wizard.includePasswords.value
            ? t('import-connections.passwords.possible', { source: sourceName })
            : t('import-connections.passwords.off')
        }}
      </p>
    </template>
    <p v-else class="text-muted-foreground">
      {{ t('import-connections.passwords.notPossible', { source: sourceName }) }}
    </p>
  </div>
</template>
