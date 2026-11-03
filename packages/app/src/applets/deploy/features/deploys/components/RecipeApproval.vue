<script setup lang="ts">
import type { DeployTarget } from '@suite/contracts';
import { ShieldCheck } from '@lucide/vue';
import { CommonButton } from '@suite/ui-kit';
import { computed, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { recipeCommands } from '../composables/view';
import { useTargetsStore } from '../stores/targets';

// The recipe's approval (review of #147, the coordinator's change to D3): nothing in a recipe runs on a Server until
// main's "Run a program?" box has approved its exact command list for this environment on this machine. The callout
// lists the lines as the project file has them; Review and allow… asks the core, which shows main's box with the list
// it resolved. A changed recipe asks again.
const props = defineProps<{ target: DeployTarget }>();
const { t } = useI18n();
const store = useTargetsStore();
const asking = shallowRef(false);
/** Why Review and allow is off: an approval on its way. */
const askingOff = computed(() => (asking.value ? t('deploy.off.approval') : null));

const commands = computed(() => {
  const section = store.recipe?.section;
  return section ? recipeCommands(section, props.target.environmentKey) : [];
});
const environment = computed(
  () => store.environment(props.target.environmentKey)?.name ?? props.target.environmentKey,
);

async function review(): Promise<void> {
  asking.value = true;
  await store.approveRecipe(props.target.environmentKey);
  asking.value = false;
}
</script>

<template>
  <section
    class="border-line bg-warning-soft mx-4 mt-3 grid gap-2 rounded-[var(--suite-radius-card)] border px-3 py-2.5 text-sm"
    :aria-label="t('deploy.approval.title')"
    data-testid="deploy.approval"
  >
    <p class="text-text font-medium">{{ t('deploy.approval.title') }}</p>
    <p class="text-text-2 text-xs">{{ t('deploy.approval.body', { environment }) }}</p>
    <ol
      v-if="commands.length > 0"
      class="bg-surface-1 grid gap-0.5 rounded-md px-3 py-2 font-mono text-xs"
      data-testid="deploy.approval.commands"
    >
      <li v-for="(line, index) in commands" :key="index" class="truncate" :title="line">{{ line }}</li>
    </ol>
    <div>
      <CommonButton
        size="sm"
        :disabled-reason="askingOff"
        data-testid="deploy.approval.review"
        @click="review"
      >
        <ShieldCheck class="size-3.5" aria-hidden="true" />
        {{ t('deploy.approval.review') }}
      </CommonButton>
    </div>
    <p v-if="askingOff" class="text-text-3 text-xs" data-testid="deploy.approval.review.disabledReason">
      {{ askingOff }}
    </p>
  </section>
</template>
