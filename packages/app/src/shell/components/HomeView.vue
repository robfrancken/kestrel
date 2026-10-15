<script setup lang="ts">
import { computed, onMounted } from 'vue';
import { useI18n } from 'vue-i18n';

import EmptyState from '#app/shared/components/EmptyState.vue';
import { useShellInternal } from '../use-shell';
import HomeSection from './home/HomeSection.vue';
import InsetPanel from './InsetPanel.vue';

// Home (home design §2): the sections features contribute, in order, on the inset panel. When every section it shows
// is empty (a first launch), one sentence and one action instead. It is the window's start screen, and covers the
// applet's view (App.vue) on the frame's colour.
const shell = useShellInternal();
const { t } = useI18n();
const shown = computed(() => shell.home.list.filter((section) => section.when?.() ?? true));
const empty = computed(() => shown.value.every((section) => section.empty?.() ?? false));
const navigateAway = (): void => {
  shell.workspace.home = false;
};

onMounted(() => {
  // PERF-1 measures cold start up to the start screen's first interactive frame (04 §6); Home is that screen now.
  if (performance.getEntriesByName('welcome-interactive').length === 0)
    requestAnimationFrame(() => performance.mark('welcome-interactive'));
});
</script>

<template>
  <div class="bg-frame absolute inset-0 flex min-h-0 flex-col">
    <InsetPanel>
      <div class="flex min-h-0 flex-1 overflow-auto" data-testid="shell.home">
        <div class="mx-auto flex w-full max-w-[1040px] min-w-0 flex-col gap-7 px-8 py-7">
          <h1 class="text-screen font-semibold">{{ t('shell.home.title') }}</h1>
          <div v-if="empty" data-testid="home.empty">
            <EmptyState
              :title="t('shell.home.empty.title')"
              :description="t('shell.home.empty.body')"
              :action="{ label: t('shell.home.empty.action'), commandId: 'connections.new' }"
            />
          </div>
          <template v-else>
            <HomeSection
              v-for="section in shown"
              :key="section.id"
              :section="section"
              :navigate-away="navigateAway"
            />
          </template>
        </div>
      </div>
    </InsetPanel>
  </div>
</template>
