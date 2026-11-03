<script setup lang="ts">
import type { Project } from '@suite/contracts';
import { CommonButton } from '@suite/ui-kit';
import { Download } from '@lucide/vue';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';
import { exportTimeline, useTimeline } from '../composables/timeline';
import { useProjectsUiStore } from '../stores/ui';
import TimelineEntry from './TimelineEntry.vue';
import TimelineFilters from './TimelineFilters.vue';

// The Project overview's Timeline tab (suite principles §6): approvals, blocks and significant actions on protected
// environments, newest first, filtered, a page at a time, live, and exportable. Local only.
const props = defineProps<{ project: Project }>();
const ctx = useShell();
const { t } = useI18n();
const ui = useProjectsUiStore();

const projectId = computed(() => props.project.id);
const filter = computed({ get: () => ui.timelineFilter, set: (value) => (ui.timelineFilter = value) });
const timeline = useTimeline(ctx, projectId, filter);

const filtered = computed(() => Object.values(filter.value).some((value) => value !== undefined));
function clearFilters(): void {
  filter.value = {};
}

const openLink = (link: string): void =>
  void ctx.links.open(link, { external: false }).catch(() => undefined);
</script>

<template>
  <section class="grid min-h-0 content-start gap-3" data-testid="projects.timeline">
    <header class="flex flex-wrap items-center gap-2">
      <TimelineFilters v-model="filter" :project="project" />
      <CommonButton
        size="sm"
        variant="outline"
        class="ml-auto"
        data-testid="projects.timeline.export"
        @click="exportTimeline(ctx, project, filter)"
      >
        <Download class="size-3.5" />{{ t('projects.timeline.export') }}
      </CommonButton>
    </header>
    <p class="text-text-2 text-xs">{{ t('projects.timeline.local') }}</p>
    <ol
      v-if="timeline.events.value.length > 0"
      class="border-line grid rounded-xl border px-2"
      data-testid="projects.timeline.list"
    >
      <TimelineEntry
        v-for="event in timeline.events.value"
        :key="event.id"
        :event="event"
        :project="project"
        @open="openLink"
      />
    </ol>
    <p v-if="timeline.loading.value" class="text-text-2 text-sm" data-testid="projects.timeline.loading">
      {{ t('projects.timeline.loading') }}
    </p>
    <div
      v-else-if="timeline.events.value.length === 0 && timeline.failed.value"
      class="text-text-2 flex flex-wrap items-center gap-2 text-sm"
      role="alert"
      data-testid="projects.timeline.failed"
    >
      {{ t('projects.timeline.failed') }}
      <CommonButton
        size="xs"
        variant="outline"
        data-testid="projects.timeline.retry"
        @click="timeline.reload()"
        >{{ t('projects.timeline.retry') }}</CommonButton
      >
    </div>
    <div
      v-else-if="timeline.events.value.length === 0 && filtered"
      class="text-text-2 flex flex-wrap items-center gap-2 text-sm"
      data-testid="projects.timeline.noMatch"
    >
      {{ t('projects.timeline.noMatch') }}
      <CommonButton
        size="xs"
        variant="outline"
        data-testid="projects.timeline.clearFilters"
        @click="clearFilters"
        >{{ t('projects.timeline.clearFilters') }}</CommonButton
      >
    </div>
    <p
      v-else-if="timeline.events.value.length === 0"
      class="text-text-2 text-sm"
      data-testid="projects.timeline.empty"
    >
      {{ t('projects.timeline.empty') }}
    </p>
    <CommonButton
      v-if="timeline.nextCursor.value !== null && !timeline.loading.value"
      size="sm"
      variant="outline"
      class="justify-self-center"
      data-testid="projects.timeline.more"
      @click="timeline.more()"
      >{{ t('projects.timeline.more') }}</CommonButton
    >
  </section>
</template>
