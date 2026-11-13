<script setup lang="ts">
import type { Project, TimelineEvent } from '@suite/contracts';
import { CommonBadge, CommonButton, CommonChip, CommonIconTile } from '@suite/ui-kit';
import { ClipboardCheck, Clock, Database, ExternalLink, Globe, Rocket, SquareTerminal } from '@lucide/vue';
import { computed, type Component } from 'vue';
import { useI18n } from 'vue-i18n';

import EnvironmentBadge from '#app/shared/components/EnvironmentBadge.vue';
import { formatDateTime } from '#app/shared/dates';
import { appletLabel } from '../composables/labels';

// One timeline entry (suite principles §6; UI design pass v2, board ProjTimeline): the time, an icon tile in its
// applet's accent with the line down to the next entry, the summary as plain text, then chips for who, what, the rung
// and where it came from, its outcome as a badge, and on the right the environment. The first entry of a day carries
// the day's label above it. An entry with a link opens it as an in-app link.
const props = defineProps<{ event: TimelineEvent; project: Project; day?: string | null; last?: boolean }>();
const emit = defineEmits<{ open: [link: string] }>();
const { t, d } = useI18n();
/** Each applet's icon on its tile; the shell's own entries get a clock. */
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
    <p v-if="day" class="text-text-3 pt-3 pb-2 text-xs font-medium tracking-[0.04em] uppercase">{{ day }}</p>
    <div class="grid grid-cols-[3rem_auto_minmax(0,1fr)_auto] gap-x-3">
      <time :datetime="event.at" :title="when" class="text-text-3 pt-1.5 text-right text-xs tabular-nums">{{
        time
      }}</time>
      <div class="flex flex-col items-center">
        <CommonIconTile :applet="event.applet" :size="30">
          <component :is="ICONS[event.applet] ?? Clock" aria-hidden="true" />
        </CommonIconTile>
        <span v-if="!last" class="bg-line my-1 w-px flex-1" aria-hidden="true" />
      </div>
      <div class="grid min-w-0 content-start gap-1.5 pb-4">
        <p class="text-text text-sm font-medium break-words">{{ event.summary }}</p>
        <div class="flex flex-wrap items-center gap-1.5">
          <CommonChip>{{ actor }}</CommonChip>
          <CommonChip>{{
            t('projects.timeline.what', {
              applet: appletLabel(event.applet, t),
              kind: t(`projects.timeline.kind.${event.kind}`),
            })
          }}</CommonChip>
          <CommonBadge
            v-if="event.outcome"
            :tone="OUTCOME_TONE[event.outcome]"
            :data-testid="`projects.timeline.entry.${event.id}.outcome`"
            >{{ t(`projects.timeline.outcome.${event.outcome}`) }}</CommonBadge
          >
          <CommonChip v-if="rung">{{ rung }}</CommonChip>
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
      <span class="pt-1">
        <EnvironmentBadge v-if="environment" :environment="environment.tag" :label="environment.name" />
        <CommonChip v-else-if="event.environmentKey">{{ event.environmentKey }}</CommonChip>
      </span>
    </div>
  </li>
</template>
