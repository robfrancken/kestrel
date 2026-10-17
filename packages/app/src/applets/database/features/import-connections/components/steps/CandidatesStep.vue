<script setup lang="ts">
import type { ImportCandidate } from '@suite/contracts';
import { CommonBadge, CommonCheckbox, CommonLabel } from '@suite/ui-kit';

import type { ImportWizard } from '#app/applets/database/features/import-connections/composables/use-import-wizard';
import { useWizardT } from '#app/applets/database/features/import-connections/composables/wizard-host';

// Step 2: the candidates with a checkbox each, their engine, where they point and any warnings. Unsupported ones are
// shown but can't be selected; their first warning says why.
const props = defineProps<{ wizard: ImportWizard; sourceName: string }>();
const t = useWizardT();

function target(candidate: ImportCandidate): string {
  const { draft } = candidate;
  if (draft.file) return t('import-connections.candidates.file', { file: draft.file });
  if (draft.socketPath) return t('import-connections.candidates.socket', { socket: draft.socketPath });
  const host = [draft.host, draft.port].filter((part) => part !== null).join(':');
  return draft.ssh ? `${host} ${t('import-connections.candidates.ssh')}` : host;
}

const checked = (key: string): boolean => props.wizard.selected.value.includes(key);
</script>

<template>
  <div class="flex flex-col gap-3" data-testid="import-connections.candidates">
    <p v-if="wizard.candidates.value.length === 0" class="text-muted-foreground text-sm">
      {{ t('import-connections.candidates.none', { source: sourceName }) }}
    </p>
    <template v-else>
      <p class="text-muted-foreground text-sm">
        {{ t('import-connections.candidates.intro') }}
        {{
          t('import-connections.candidates.selected', {
            selected: wizard.selected.value.length,
            total: wizard.candidates.value.filter((c) => c.supported).length,
          })
        }}
      </p>
      <ul class="flex flex-col gap-1">
        <li
          v-for="candidate in wizard.candidates.value"
          :key="candidate.key"
          class="flex items-start gap-2 border-line bg-surface-1 rounded-xl border px-2 py-1.5"
          :class="{ 'opacity-60': !candidate.supported }"
          :data-testid="`import-connections.candidate.${candidate.key}`"
        >
          <CommonCheckbox
            :id="`import-candidate-${candidate.key}`"
            class="mt-0.5"
            :model-value="checked(candidate.key)"
            :disabled="!candidate.supported"
            :data-testid="`import-connections.candidate.${candidate.key}.check`"
            @update:model-value="wizard.toggle(candidate.key)"
          />
          <div class="flex min-w-0 flex-1 flex-col gap-0.5">
            <CommonLabel :for="`import-candidate-${candidate.key}`" class="flex items-center gap-2">
              <span class="truncate">{{ candidate.name }}</span>
              <CommonBadge variant="secondary">{{ candidate.engine }}</CommonBadge>
              <CommonBadge v-if="!candidate.supported" variant="outline">
                {{ t('import-connections.candidates.unsupported') }}
              </CommonBadge>
            </CommonLabel>
            <span class="text-muted-foreground truncate text-xs">{{ target(candidate) }}</span>
            <ul v-if="candidate.warnings.length > 0" class="text-warning text-xs">
              <li v-for="(warning, i) in candidate.warnings" :key="i">{{ warning }}</li>
            </ul>
          </div>
        </li>
      </ul>
    </template>
  </div>
</template>
