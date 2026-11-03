<script setup lang="ts">
import { CommonButton } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import EmptyState from '#app/shared/components/EmptyState.vue';
import ShortcutHint from '#app/shared/components/ShortcutHint.vue';
import { useProject } from '../composables/project';
import { useSitesStore } from '../stores/sites';
import { useManagerUiStore } from '../stores/ui';

// What the manager shows with no site to show (local sites design §11.2): the active Project's own empty state when
// that Project has no site yet, else the one for no sites at all. One sentence, one primary action and its keycap.
const { t } = useI18n();
const store = useSitesStore();
const ui = useManagerUiStore();
const project = useProject(() => store.projectId);
const projectName = computed(() => project.value?.name ?? '');
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col">
    <EmptyState
      v-if="store.projectId !== null"
      :title="t('sites.empty.project', { name: projectName })"
      :description="t('sites.empty.projectHelp')"
      data-testid="sites.empty.project"
    >
      <div class="flex items-center justify-center gap-2.5">
        <CommonButton
          :disabled="project === null"
          :title="project === null ? t('sites.empty.why.loading') : undefined"
          data-testid="sites.empty.addProject"
          @click="ui.openAdd(project?.rootPath ?? null)"
          >{{ t('sites.empty.addProject', { name: projectName }) }}</CommonButton
        >
        <ShortcutHint command-id="sites.add" />
      </div>
    </EmptyState>
    <EmptyState
      v-else
      :title="t('sites.empty.none')"
      :description="t('sites.empty.noneHelp')"
      data-testid="sites.empty.none"
    >
      <div class="flex items-center justify-center gap-2.5">
        <CommonButton data-testid="sites.empty.add" @click="ui.openAdd()">{{
          t('sites.add.submit')
        }}</CommonButton>
        <ShortcutHint command-id="sites.add" />
      </div>
    </EmptyState>
  </div>
</template>
