<script setup lang="ts">
import type { Project } from '@suite/contracts';
import { CommonButton } from '@suite/ui-kit';
import { Download, Lock } from '@lucide/vue';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { useSettingsStore } from '#app/shell/stores/settings';
import { useShell } from '#app/shell/use-shell';
import { exportTimeline, useTimeline } from '../composables/timeline';
import { useProjectsUiStore } from '../stores/ui';
import TimelineEntry from './TimelineEntry.vue';
import TimelineFilters from './TimelineFilters.vue';

// A Project's timeline, a view of its page (suite principles §6; UI design pass v2, board ProjTimeline): approvals,
// blocks and significant actions on protected environments, newest first in one card with the days labelled
// (Today, Yesterday, then the date), filtered, a page at a time, live, and exportable; and a grey line saying how long
// this computer keeps it. Local only.
const props = defineProps<{ project: Project }>();
const ctx = useShell();
const { t, d } = useI18n();
const ui = useProjectsUiStore();
const settings = useSettingsStore();

const projectId = computed(() => props.project.id);
const filter = computed({ get: () => ui.timelineFilter, set: (value) => (ui.timelineFilter = value) });
const timeline = useTimeline(ctx, projectId, filter);

const filtered = computed(() => Object.values(filter.value).some((value) => value !== undefined));
function clearFilters(): void {
  filter.value = {};
}

/** Each entry's day label when it starts a day, else null. */
const dayLabels = computed(() => {
  const dayOf = (iso: string): number => new Date(iso).setHours(0, 0, 0, 0);
  const today = new Date().setHours(0, 0, 0, 0);
  const events = timeline.events.value;
  return events.map((event, index) => {
    const day = dayOf(event.at);
    if (index > 0 && dayOf(events[index - 1]?.at ?? '') === day) return null;
    if (day === today) return t('projects.timeline.today');
    if (day === today - 86_400_000) return t('projects.timeline.yesterday');
    return d(new Date(day), { weekday: 'long', day: 'numeric', month: 'long' });
  });
});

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
    <ol
      v-if="timeline.events.value.length > 0"
      class="bg-background grid rounded-[14px] px-4 pt-1 pb-2 shadow-[0_0_0_1px_var(--border),0_1px_3px_var(--line-faint)] dark:bg-card"
      data-testid="projects.timeline.list"
    >
      <TimelineEntry
        v-for="(event, index) in timeline.events.value"
        :key="event.id"
        :event="event"
        :project="project"
        :day="dayLabels[index]"
        :last="index === timeline.events.value.length - 1"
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
    <p
      class="bg-surface-2 text-text-2 flex items-center gap-2 justify-self-start rounded-[10px] px-3 py-2 text-xs"
      data-testid="projects.timeline.kept"
    >
      <Lock class="text-text-3 size-3.5 shrink-0" aria-hidden="true" />
      {{ t('projects.timeline.kept', { n: settings.settings['timeline.retention'].days }) }}
    </p>
  </section>
</template>
