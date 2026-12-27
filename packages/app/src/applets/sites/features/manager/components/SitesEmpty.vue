<script setup lang="ts">
import { appletName } from '@suite/brand';
import { Globe } from '@lucide/vue';
import { CommonButton } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import EmptyState from '#app/shared/components/EmptyState.vue';
import ShortcutHint from '#app/shared/components/ShortcutHint.vue';
import { useProject } from '../composables/project';
import { useSitesStore } from '../stores/sites';
import { useManagerUiStore } from '../stores/ui';

// What the manager shows with no site to show (local sites design §11.2): the active Project's own empty state when
// that Project has no site yet, else the one for no sites at all. The applet's first screen, as board PatEmpty draws
// every applet's: its tile and name, the heading, one primary action and its keycap.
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
      size="page"
      :title="t('sites.empty.project', { name: projectName })"
      :eyebrow="appletName('sites')"
      data-testid="sites.empty.project"
    >
      <template #icon><Globe aria-hidden="true" /></template>
      <div class="flex items-center gap-2.5">
        <CommonButton
          :disabled-reason="project === null ? t('sites.empty.why.loading') : undefined"
          data-testid="sites.empty.addProject"
          @click="ui.openAdd(project?.rootPath ?? null)"
          >{{ t('sites.empty.addProject', { name: projectName }) }}</CommonButton
        >
        <ShortcutHint command-id="sites.add" />
      </div>
    </EmptyState>
    <EmptyState
      v-else
      size="page"
      :title="t('sites.empty.none')"
      :eyebrow="appletName('sites')"
      data-testid="sites.empty.none"
    >
      <template #icon><Globe aria-hidden="true" /></template>
      <div class="flex items-center gap-2.5">
        <CommonButton data-testid="sites.empty.add" @click="ui.openAdd()">{{
          t('sites.add.title')
        }}</CommonButton>
        <ShortcutHint command-id="sites.add" />
      </div>
    </EmptyState>
  </div>
</template>
