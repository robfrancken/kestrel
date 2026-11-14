<script setup lang="ts">
import { computed, onMounted } from 'vue';

import { useShellInternal } from '../use-shell';
import HomeProject from './home/HomeProject.vue';
import HomeWelcome from './home/HomeWelcome.vue';

// Home (UI design pass §3): the window's Project, its applets and its recent work (board Home); with no Project, the
// welcome (board FirstRun). It is the window's start screen, and covers the applet's view (App.vue).
const shell = useShellInternal();
const project = computed(() => shell.home.projectDefinition?.current() ?? null);

onMounted(() => {
  // PERF-1 measures cold start up to the start screen's first interactive frame (04 §6); Home is that screen now.
  if (performance.getEntriesByName('welcome-interactive').length === 0)
    requestAnimationFrame(() => performance.mark('welcome-interactive'));
});
</script>

<template>
  <div class="bg-surface-1 dark:bg-surface-2 absolute inset-0 flex min-h-0 flex-col">
    <div class="flex min-h-0 flex-1 overflow-auto" data-testid="shell.home">
      <HomeProject
        v-if="project && shell.home.projectDefinition"
        :name="project.name"
        :folder="project.folder"
        :environments="project.environments"
        :definition="shell.home.projectDefinition"
      />
      <HomeWelcome v-else />
    </div>
  </div>
</template>
