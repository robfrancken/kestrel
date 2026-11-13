<script setup lang="ts">
import type { EnvironmentTag, ProjectEnvironment, TimelineEvent } from '@suite/contracts';
import { CommonAvatar, CommonAvatarFallback, CommonBadge, type CommonStatusTone } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { formatDateTime } from '#app/shared/dates';
import { homeAge } from '#app/shell/components/home/age';

// One event in a Project's recent work (boards Home v2 and ProjPage v2): who did it (an avatar: "You", or an agent's
// initials), what happened, where (the environment as a badge, red for production and amber for staging) and how
// long ago. Home's Activity and the Project page's Timeline card list them.
const props = defineProps<{ event: TimelineEvent; environment: ProjectEnvironment | null; now: Date }>();
const { t } = useI18n();

/** Where it happened, in the colour that environment's badge has everywhere: loud for production and staging. */
const TONE: Partial<Record<EnvironmentTag, CommonStatusTone>> = { production: 'danger', staging: 'warning' };

const initials = computed(() =>
  (props.event.actor.kind === 'user' ? t('projects.home.lately.you') : props.event.actor.name)
    .slice(0, 2)
    .toUpperCase(),
);
const tone = computed(() => (props.environment && TONE[props.environment.tag]) ?? 'neutral');
const when = computed(() =>
  homeAge(props.event.at, props.now, 'short', {
    now: t('shell.home.age.now'),
    yesterday: t('shell.home.age.yesterday'),
  }),
);
</script>

<template>
  <li class="flex items-start gap-2.5 px-3 py-2">
    <CommonAvatar class="size-[26px]" aria-hidden="true">
      <CommonAvatarFallback
        class="text-[10px] font-semibold"
        :class="
          event.actor.kind === 'user'
            ? 'bg-primary text-primary-foreground'
            : 'bg-applet-code text-primary-foreground'
        "
        >{{ initials }}</CommonAvatarFallback
      >
    </CommonAvatar>
    <div class="min-w-0 flex-1">
      <div class="text-text text-xs font-medium" translate="no">{{ event.summary }}</div>
      <div class="mt-1 flex flex-wrap items-center gap-1.5">
        <CommonBadge v-if="environment" :tone="tone" translate="no">{{ environment.name }}</CommonBadge>
        <time class="text-text-3 text-xs" :datetime="event.at" :title="formatDateTime(event.at)">{{
          when
        }}</time>
      </div>
    </div>
  </li>
</template>
