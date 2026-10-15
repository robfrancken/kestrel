<script setup lang="ts">
import type { TimelineEvent } from '@suite/contracts';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import EnvironmentBadge from '#app/shared/components/EnvironmentBadge.vue';
import HomeCard from '#app/shell/components/home/HomeCard.vue';
import HomeCards from '#app/shell/components/home/HomeCards.vue';
import { useActivityStore } from '#app/features/projects/stores/activity';
import { useProjectsStore } from '#app/features/projects/stores/projects';
import { useProjectsUiStore } from '#app/features/projects/stores/ui';

// Home's Recent activity (home design §3 item 4): the newest events across every Project: what happened, where
// (the Project and its environment's pill) and when. A card opens that Project's Timeline tab.
defineProps<{ navigateAway: () => void }>();
const { t } = useI18n();
const activity = useActivityStore();
const projects = useProjectsStore();
const ui = useProjectsUiStore();

const what = (event: TimelineEvent): string =>
  [
    t(`projects.timeline.kind.${event.kind}`),
    event.outcome ? t(`projects.timeline.outcome.${event.outcome}`) : '',
  ]
    .filter((part) => part !== '')
    .join(' · ');
const rows = computed(() =>
  activity.events.map((event) => {
    const project = projects.byId(event.projectId);
    return {
      event,
      what: what(event),
      project: project?.name ?? '',
      environment: project?.environments.find((e) => e.key === event.environmentKey) ?? null,
      when: new Date(event.at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }),
    };
  }),
);
</script>

<template>
  <HomeCards>
    <HomeCard
      v-for="row in rows"
      :key="row.event.id"
      :testid="`home.card.event.${row.event.id}`"
      @click="ui.showTimeline(row.event.projectId, {})"
    >
      <span class="truncate font-medium" :title="row.event.summary">{{ row.event.summary }}</span>
      <span class="text-text-2 truncate text-xs">{{ row.what }}</span>
      <span class="text-text-2 flex min-w-0 flex-wrap items-center gap-1.5 text-xs">
        <span class="truncate">{{ row.project }}</span>
        <EnvironmentBadge
          v-if="row.environment"
          :environment="row.environment.tag"
          :label="row.environment.name"
        />
        <time class="ml-auto" :datetime="row.event.at">{{ row.when }}</time>
      </span>
    </HomeCard>
  </HomeCards>
</template>
