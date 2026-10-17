<script setup lang="ts">
import { computed, onMounted } from 'vue';
import { useI18n } from 'vue-i18n';

import type { HomeSectionDefinition } from '../types';
import { useShellInternal } from '../use-shell';
import HomeFirstRun from './home/HomeFirstRun.vue';
import HomeHero from './home/HomeHero.vue';
import HomeSection from './home/HomeSection.vue';
import InsetPanel from './InsetPanel.vue';

// Home (home design §2, approved canvas): the search field and the two ways to add something, then the sections
// features contribute, in order, on the inset panel. An aside section shares a row with the section before it (Recent
// activity beside Databases) once the panel is wide enough. When every section it shows is empty (a first launch), the
// first-run welcome instead. It is the window's start screen, and covers the applet's view (App.vue).
const shell = useShellInternal();
const { t } = useI18n();
const shown = computed(() => shell.home.list.filter((section) => section.when?.() ?? true));
const empty = computed(() => shown.value.every((section) => section.empty?.() ?? false));

interface Row {
  key: string;
  sections: HomeSectionDefinition[];
}
const rows = computed(() => {
  const rows: Row[] = [];
  for (const section of shown.value) {
    const last = rows.at(-1);
    if (section.aside && last?.sections.length === 1 && !last.sections[0]?.aside) last.sections.push(section);
    else rows.push({ key: section.id, sections: [section] });
  }
  return rows;
});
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
      <div class="@container flex min-h-0 flex-1 overflow-auto" data-testid="shell.home">
        <h1 class="sr-only">{{ t('shell.home.title') }}</h1>
        <HomeFirstRun v-if="empty" />
        <div v-else class="mx-auto flex w-full max-w-[1180px] min-w-0 flex-col gap-[30px] px-[40px] py-[28px]">
          <HomeHero />
          <div
            v-for="row in rows"
            :key="row.key"
            class="grid min-w-0 items-start gap-6"
            :class="{ '@4xl:grid-cols-[minmax(0,1.72fr)_minmax(0,1fr)]': row.sections.length > 1 }"
            :data-columns="row.sections.length"
            data-testid="home.row"
          >
            <HomeSection
              v-for="section in row.sections"
              :key="section.id"
              :section="section"
              :navigate-away="navigateAway"
            />
          </div>
        </div>
      </div>
    </InsetPanel>
  </div>
</template>
