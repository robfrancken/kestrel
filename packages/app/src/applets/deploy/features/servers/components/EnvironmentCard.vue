<script setup lang="ts">
import { CommonButton } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { useWorkspaceStore } from '#app/shell/stores/workspace';
import { servers } from '../composables/context';

// One linked Project environment in a section (plan §3.4): its name, what its project file says (the slot, read-only)
// and its actions. The project file is edited in the environment's Recipe, so Edit in recipe opens the environment in
// the deploys view at its Recipe tab (deploy.openTarget) when it is the window's Project.
const props = defineProps<{
  section: 'site' | 'workers' | 'cron';
  environment: { projectId: string; environmentKey: string; projectName: string };
}>();
const { t } = useI18n();
const workspace = useWorkspaceStore();
const own = computed(() => workspace.activeProject?.projectId === props.environment.projectId);
const testid = computed(() => `deploy.server.${props.section}.${props.environment.environmentKey}`);

const editRecipe = (): void =>
  void servers()
    .commands.execute('deploy.openTarget', {
      projectId: props.environment.projectId,
      environmentKey: props.environment.environmentKey,
      payload: { tab: 'recipe' },
    })
    .catch(() => undefined);
</script>

<template>
  <article class="border-line grid gap-3 rounded-[var(--suite-radius-card)] border p-3" :data-testid="testid">
    <header class="flex flex-wrap items-center gap-2">
      <h3 class="text-text text-sm font-semibold">
        {{ t('deploy.server.environment', environment) }}
      </h3>
      <CommonButton
        v-if="own"
        size="sm"
        variant="ghost"
        class="ml-auto"
        :data-testid="`${testid}.recipe`"
        @click="editRecipe"
        >{{ t('deploy.server.editRecipe') }}</CommonButton
      >
    </header>
    <slot />
    <div v-if="$slots['actions']" class="flex flex-wrap items-center gap-2">
      <slot name="actions" />
    </div>
  </article>
</template>
