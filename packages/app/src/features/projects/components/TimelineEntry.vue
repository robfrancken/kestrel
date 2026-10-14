<script setup lang="ts">
import type { Project, TimelineEvent } from '@suite/contracts';
import { CommonButton } from '@suite/ui-kit';
import { ExternalLink } from '@lucide/vue';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import EnvironmentBadge from '../../../shared/components/EnvironmentBadge.vue';
import { appletLabel } from '../composables/labels';

// One timeline entry (suite principles §6): when, where, which applet, what and how it ended, the rung and where it
// came from, who, and the summary as plain text. An entry with a link opens it as an in-app link.
const props = defineProps<{ event: TimelineEvent; project: Project }>();
const emit = defineEmits<{ open: [link: string] }>();
const { t } = useI18n();

const environment = computed(() =>
  props.project.environments.find((e) => e.key === props.event.environmentKey),
);
const when = computed(() => new Date(props.event.at).toLocaleString());
const rung = computed(() => {
  const { rung: value, rungSource } = props.event;
  if (value === null) return null;
  const name = t(`projects.timeline.rung.${value}`);
  return rungSource === null
    ? name
    : t('projects.timeline.rungFrom', { rung: name, source: t(`projects.timeline.source.${rungSource}`) });
});
const actor = computed(() =>
  props.event.actor.kind === 'agent'
    ? t('projects.timeline.actor.agent', { name: props.event.actor.name })
    : t('projects.timeline.actor.user'),
);
</script>

<template>
  <li class="grid gap-1 rounded-md border p-2 text-sm" :data-testid="`projects.timeline.entry.${event.id}`">
    <div class="text-muted-foreground flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
      <time :datetime="event.at">{{ when }}</time>
      <EnvironmentBadge v-if="environment" :environment="environment.tag" />
      <span v-else-if="event.environmentKey">{{ event.environmentKey }}</span>
      <span>{{ appletLabel(event.applet, t) }}</span>
      <span class="text-foreground font-medium">{{ t(`projects.timeline.kind.${event.kind}`) }}</span>
      <span v-if="event.outcome" :data-testid="`projects.timeline.entry.${event.id}.outcome`">{{
        t(`projects.timeline.outcome.${event.outcome}`)
      }}</span>
      <span v-if="rung">{{ rung }}</span>
      <span>{{ actor }}</span>
      <CommonButton
        v-if="event.link"
        size="xs"
        variant="ghost"
        class="ml-auto"
        :data-testid="`projects.timeline.entry.${event.id}.open`"
        @click="emit('open', event.link)"
      >
        <ExternalLink class="size-3" />{{ t('projects.timeline.open') }}
      </CommonButton>
    </div>
    <p class="break-words">{{ event.summary }}</p>
  </li>
</template>
