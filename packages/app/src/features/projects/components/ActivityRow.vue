<script setup lang="ts">
import type { EnvironmentTag, ProjectEnvironment, TimelineEvent } from '@suite/contracts';
import { UserRound } from '@lucide/vue';
import { CommonAvatar, CommonAvatarFallback, CommonBadge, type CommonStatusTone } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { formatDateTime } from '#app/shared/dates';
import { initialsOf } from '#app/shared/initials';
import { homeAge } from '#app/shell/components/home/age';

// One event in a Project's recent work (boards Home v2 and ProjPage v2): who did it (an avatar: an agent's initials, or
// a person icon for you, whose name the timeline doesn't hold: never letters cut from a word), what happened, where (the environment as a badge, red for production and amber for staging) and how
// long ago. Home's Activity and the Project page's Timeline card list them.
const props = defineProps<{ event: TimelineEvent; environment: ProjectEnvironment | null; now: Date }>();
const { t } = useI18n();

/** Where it happened, in the colour that environment's badge has everywhere: loud for production and staging. */
const TONE: Partial<Record<EnvironmentTag, CommonStatusTone>> = { production: 'danger', staging: 'warning' };

/** An agent's initials; null for the user, who gets a person icon. */
const initials = computed(() =>
  props.event.actor.kind === 'agent' ? initialsOf(props.event.actor.name) : null,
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
        class="bg-neutral-soft text-[10px] font-semibold"
        :class="initials === null ? 'text-text-2' : 'text-text'"
        data-testid="projects.activity.avatar"
      >
        <template v-if="initials !== null">{{ initials }}</template>
        <UserRound v-else class="size-3.5" aria-hidden="true" data-testid="projects.activity.avatar.person" />
      </CommonAvatarFallback>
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
