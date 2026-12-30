<script setup lang="ts">
import type { Project, TimelineEvent } from '@suite/contracts';
import { CommonBadge, CommonButton, CommonMetaLine } from '@suite/ui-kit';
import { ClipboardCheck, Clock, Database, ExternalLink, Globe, Rocket, SquareTerminal } from '@lucide/vue';
import { computed, type Component } from 'vue';
import { useI18n } from 'vue-i18n';

import EnvironmentBadge from '#app/shared/components/EnvironmentBadge.vue';
import { formatDateTime } from '#app/shared/dates';
import { appletLabel } from '../composables/labels';

// One timeline entry (suite principles §6; UI design pass v2, board ProjTimeline): the time, its applet's icon on the
// line down to the next entry, the summary as plain text, then one quiet line of who, what, the rung and where it came
// from, its outcome as a badge, and on the right the environment. Words, no tile or chips (calm-UI pass, 2026-12-30). The first entry of a day carries
// the day's label above it. An entry with a link opens it as an in-app link.
const props = defineProps<{ event: TimelineEvent; project: Project; day?: string | null; last?: boolean }>();
const emit = defineEmits<{ open: [link: string] }>();
const { t, d } = useI18n();
/** Each applet's icon on the line; the shell's own entries get a clock. */
const ICONS: Record<string, Component> = {
  database: Database,
  code: SquareTerminal,
  sites: Globe,
  review: ClipboardCheck,
  deploy: Rocket,
};
const time = computed(() => d(new Date(props.event.at), { hour: '2-digit', minute: '2-digit' }));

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
  <li class="grid" :data-testid="`projects.timeline.entry.${event.id}`">
    <p v-if="day" class="text-text-3 text-xs font-medium pt-3 pb-2">{{ day }}</p>
    <div class="grid grid-cols-[3rem_auto_minmax(0,1fr)_auto] gap-x-3">
      <time :datetime="event.at" :title="when" class="text-text-3 pt-0.5 text-right text-xs tabular-nums">{{
        time
      }}</time>
      <div class="flex flex-col items-center pt-0.5">
        <component
          :is="ICONS[event.applet] ?? Clock"
          class="text-text-3 size-4 shrink-0"
          aria-hidden="true"
        />
        <span v-if="!last" class="bg-line my-1.5 w-px flex-1" aria-hidden="true" />
      </div>
      <div class="grid min-w-0 content-start gap-1 pb-5">
        <p class="text-text text-sm break-words">{{ event.summary }}</p>
        <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
          <CommonMetaLine :data-testid="`projects.timeline.entry.${event.id}.facts`">
            <span>{{ actor }}</span>
            <span>{{
              t('projects.timeline.what', {
                applet: appletLabel(event.applet, t),
                kind: t(`projects.timeline.kind.${event.kind}`),
              })
            }}</span>
            <span v-if="rung">{{ rung }}</span>
          </CommonMetaLine>
          <CommonBadge
            v-if="event.outcome"
            :tone="OUTCOME_TONE[event.outcome]"
            :data-testid="`projects.timeline.entry.${event.id}.outcome`"
            >{{ t(`projects.timeline.outcome.${event.outcome}`) }}</CommonBadge
          >
          <CommonButton
            v-if="event.link"
            size="xs"
            variant="ghost"
            class="h-auto px-1 py-0.5 text-xs"
            :data-testid="`projects.timeline.entry.${event.id}.open`"
            @click="emit('open', event.link)"
          >
            <ExternalLink class="size-3" />{{ t('projects.timeline.open') }}
          </CommonButton>
        </div>
      </div>
      <span class="-mt-0.5">
        <EnvironmentBadge v-if="environment" :environment="environment.tag" :label="environment.name" />
        <span v-else-if="event.environmentKey" class="text-text-2 text-xs">{{ event.environmentKey }}</span>
      </span>
    </div>
  </li>
</template>
