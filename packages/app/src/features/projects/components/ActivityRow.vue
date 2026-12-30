<script setup lang="ts">
import type { ProjectEnvironment, TimelineEvent } from '@suite/contracts';
import { CommonMetaLine } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { formatDateTime } from '#app/shared/dates';
import { homeAge } from '#app/shell/components/home/age';

// One event in a Project's recent work (boards Home v2 and ProjPage v2): what happened, then one quiet line of where
// (the environment as a dot in its colour and its name), who (an agent by name, or "You", whose name the timeline
// doesn't hold: never letters cut from a word) and how long ago. Calm-UI pass 19: no avatar, and the environment is
// a dot and a word, not a pill: a past event doesn't ask for attention, and a list of production events was a column
// of red pills. Home's Activity and the Project page's Timeline card list them.
const props = defineProps<{ event: TimelineEvent; environment: ProjectEnvironment | null; now: Date }>();
const { t } = useI18n();

const actor = computed(() =>
  props.event.actor.kind === 'agent'
    ? t('projects.timeline.actor.agent', { name: props.event.actor.name })
    : t('projects.timeline.actor.user'),
);
const when = computed(() =>
  homeAge(props.event.at, props.now, 'short', {
    now: t('shell.home.age.now'),
    yesterday: t('shell.home.age.yesterday'),
  }),
);
</script>

<template>
  <li class="grid min-w-0 gap-1 px-3 py-2">
    <div class="text-text text-xs font-medium" translate="no">{{ event.summary }}</div>
    <CommonMetaLine class="text-xs" data-testid="projects.activity.facts">
      <span
        v-if="environment"
        class="inline-flex items-center gap-1.5"
        translate="no"
        data-testid="projects.activity.environment"
        ><span
          class="size-1.5 shrink-0 rounded-full"
          :style="{ background: `var(--env-${environment.tag})` }"
          aria-hidden="true"
        />{{ environment.name }}</span
      >
      <span data-testid="projects.activity.actor">{{ actor }}</span>
      <time :datetime="event.at" :title="formatDateTime(event.at)">{{ when }}</time>
    </CommonMetaLine>
  </li>
</template>
