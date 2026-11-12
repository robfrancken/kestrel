<script setup lang="ts">
import { CommonButton } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { formatDateTime } from '#app/shared/dates';
import { homeAge, useNow } from '#app/shell/components/home/age';
import { useShell } from '#app/shell/use-shell';
import { showProject } from '#app/features/projects/composables/page';
import { useActivityStore } from '#app/features/projects/stores/activity';
import { useProjectsStore } from '#app/features/projects/stores/projects';

// Home's "Lately" (UI design pass §3, board Home): the window's Project's three newest events as plain lines, what
// happened, where and when, then a link to everything on its Timeline.
const { t } = useI18n();
const activity = useActivityStore();
const projects = useProjectsStore();
const ctx = useShell();
const now = useNow();
/** Between what happened, where and when. */
const SEPARATOR = ' · ';

const project = computed(() => projects.active?.project ?? null);
const lines = computed(() =>
  activity.events.map((event) => ({
    event,
    environment: project.value?.environments.find((e) => e.key === event.environmentKey)?.name ?? null,
    when: homeAge(event.at, now.value, 'long', {
      now: t('shell.home.age.inSentence.now'),
      yesterday: t('shell.home.age.inSentence.yesterday'),
    }),
    full: formatDateTime(event.at),
  })),
);

function showTimeline(): void {
  if (project.value) showProject(ctx.pages, project.value.id, { timeline: {} });
}
</script>

<template>
  <section class="flex flex-col" aria-labelledby="home-lately" data-testid="home.section.activity">
    <h2 id="home-lately" class="text-text-3 mb-1.5 text-xs font-medium">
      {{ t('projects.home.lately.title') }}
    </h2>
    <ol role="list" class="flex flex-col">
      <li
        v-for="line in lines"
        :key="line.event.id"
        class="text-text-2 py-2.5"
        :data-testid="`home.event.${line.event.id}`"
      >
        <span class="text-text font-medium" translate="no">{{ line.event.summary }}</span>
        <span v-if="line.environment" translate="no">{{ `${SEPARATOR}${line.environment}` }}</span>
        <span class="text-text-3"
          >{{ SEPARATOR }}<time :datetime="line.event.at" :title="line.full">{{ line.when }}</time></span
        >
      </li>
      <li v-if="lines.length === 0" class="text-text-2 py-2.5" data-testid="home.section.activity.empty">
        {{ t('projects.home.lately.empty') }}
      </li>
    </ol>
    <CommonButton
      variant="link"
      class="text-text-2 hover:text-text mt-1.5 h-auto self-start p-0 text-xs font-normal"
      data-testid="home.link.activity"
      @click="showTimeline"
      >{{ t('projects.home.lately.all', { name: project?.name ?? '' }) }}</CommonButton
    >
  </section>
</template>
