<script setup lang="ts">
import { CommonButton, CommonListCard } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { useNow } from '#app/shell/components/home/age';
import { useShell } from '#app/shell/use-shell';
import ActivityRow from '#app/features/projects/components/ActivityRow.vue';
import { showProject } from '#app/features/projects/composables/page';
import { useActivityStore } from '#app/features/projects/stores/activity';
import { useProjectsStore } from '#app/features/projects/stores/projects';

// Home's Activity (UI design pass §3, board Home v2): the window's Project's three newest events (ActivityRow), then the
// Timeline button for everything.
const { t } = useI18n();
const activity = useActivityStore();
const projects = useProjectsStore();
const ctx = useShell();
const now = useNow();

const project = computed(() => projects.active?.project ?? null);
const environmentOf = (key: string | null) => project.value?.environments.find((e) => e.key === key) ?? null;

function showTimeline(): void {
  if (project.value) showProject(ctx.pages, project.value.id, { timeline: {} });
}
</script>

<template>
  <CommonListCard :title="t('projects.home.lately.title')" data-testid="home.section.activity">
    <template #action>
      <CommonButton
        variant="ghost"
        class="text-text-2"
        data-testid="home.link.activity"
        @click="showTimeline"
        >{{ t('projects.home.lately.all') }}</CommonButton
      >
    </template>
    <ol role="list" class="m-0 flex list-none flex-col p-0">
      <ActivityRow
        v-for="event in activity.events"
        :key="event.id"
        :event="event"
        :environment="environmentOf(event.environmentKey)"
        :now="now"
        :data-testid="`home.event.${event.id}`"
      />
      <li
        v-if="activity.events.length === 0"
        class="text-text-2 px-3 py-2 text-xs"
        data-testid="home.section.activity.empty"
      >
        {{ t('projects.home.lately.empty') }}
      </li>
    </ol>
  </CommonListCard>
</template>
