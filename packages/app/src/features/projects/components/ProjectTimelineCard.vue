<script setup lang="ts">
import type { Project, TimelineFilter } from '@suite/contracts';
import { CommonButton, CommonListCard } from '@suite/ui-kit';
import { computed, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { useNow } from '#app/shell/components/home/age';
import { useShell } from '#app/shell/use-shell';
import { useTimeline } from '../composables/timeline';
import ActivityRow from './ActivityRow.vue';

// The Project page's Timeline card (board ProjPage v2): its three newest events, kept current as the core appends
// more, and See all, which shows the whole Timeline.
const LATEST = 3;
const props = defineProps<{ project: Project }>();
const emit = defineEmits<{ all: [] }>();
const { t } = useI18n();
const ctx = useShell();
const now = useNow();
const timeline = useTimeline(
  ctx,
  computed(() => props.project.id),
  shallowRef<TimelineFilter>({}),
);
const latest = computed(() => timeline.events.value.slice(0, LATEST));
const environmentOf = (key: string | null) => props.project.environments.find((e) => e.key === key) ?? null;
</script>

<template>
  <CommonListCard :title="t('projects.overview.tab.timeline')" data-testid="projects.overview.timelineCard">
    <template #action>
      <CommonButton
        variant="ghost"
        class="text-text-2"
        data-testid="projects.overview.timelineAll"
        @click="emit('all')"
        >{{ t('projects.overview.seeAll') }}</CommonButton
      >
    </template>
    <ol role="list" class="m-0 flex list-none flex-col p-0">
      <ActivityRow
        v-for="event in latest"
        :key="event.id"
        :event="event"
        :environment="environmentOf(event.environmentKey)"
        :now="now"
        :data-testid="`projects.overview.event.${event.id}`"
      />
      <li
        v-if="latest.length === 0 && !timeline.loading.value"
        class="text-text-2 px-3 py-2 text-xs"
        data-testid="projects.overview.timelineCard.empty"
      >
        {{ t('projects.home.lately.empty') }}
      </li>
    </ol>
  </CommonListCard>
</template>
