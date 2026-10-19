<script setup lang="ts">
import type { Project, TimelineEvent } from '@suite/contracts';
import { CommonButton } from '@suite/ui-kit';
import { ExternalLink } from '@lucide/vue';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import EnvironmentBadge from '#app/shared/components/EnvironmentBadge.vue';
import StatusPill from '#app/shared/components/StatusPill.vue';
import { formatDateTime } from '#app/shared/dates';
import { appletLabel } from '../composables/labels';

// One timeline entry (suite principles §6): when, where, which applet, what and how it ended, the rung and where it
// came from, who, and the summary as plain text. An entry with a link opens it as an in-app link.
const props = defineProps<{ event: TimelineEvent; project: Project }>();
const emit = defineEmits<{ open: [link: string] }>();
const { t } = useI18n();

/** What each recorded outcome means at a glance; the label always says it in words too. */
const OUTCOME_TONE = {
  approved: 'success',
  ok: 'success',
  blocked: 'warning',
  cancelled: 'neutral',
  failed: 'danger',
} as const satisfies Record<
  NonNullable<TimelineEvent['outcome']>,
  'success' | 'warning' | 'neutral' | 'danger'
>;

const environment = computed(() =>
  props.project.environments.find((e) => e.key === props.event.environmentKey),
);
const when = computed(() => formatDateTime(props.event.at));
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
  <li
    class="border-line-faint grid gap-1 border-b px-1 py-2 text-sm last:border-b-0"
    :data-testid="`projects.timeline.entry.${event.id}`"
  >
    <div class="text-text-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
      <time :datetime="event.at">{{ when }}</time>
      <EnvironmentBadge v-if="environment" :environment="environment.tag" />
      <span v-else-if="event.environmentKey">{{ event.environmentKey }}</span>
      <span>{{ appletLabel(event.applet, t) }}</span>
      <span class="text-text font-medium">{{ t(`projects.timeline.kind.${event.kind}`) }}</span>
      <StatusPill
        v-if="event.outcome"
        :tone="OUTCOME_TONE[event.outcome]"
        :label="t(`projects.timeline.outcome.${event.outcome}`)"
        :data-testid="`projects.timeline.entry.${event.id}.outcome`"
      />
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
