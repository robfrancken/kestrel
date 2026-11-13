<script setup lang="ts">
import type { EnvironmentTag, TimelineActor } from '@suite/contracts';
import {
  CommonAvatar,
  CommonAvatarFallback,
  CommonBadge,
  CommonButton,
  CommonListCard,
  type CommonStatusTone,
} from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { formatDateTime } from '#app/shared/dates';
import { homeAge, useNow } from '#app/shell/components/home/age';
import { useShell } from '#app/shell/use-shell';
import { showProject } from '#app/features/projects/composables/page';
import { useActivityStore } from '#app/features/projects/stores/activity';
import { useProjectsStore } from '#app/features/projects/stores/projects';

// Home's Activity (UI design pass §3, board Home v2): the window's Project's three newest events, each with who did it
// (an avatar), what happened, where (the environment as a badge, red for production and amber for staging) and how
// long ago, then the Timeline button for everything.
const { t } = useI18n();
const activity = useActivityStore();
const projects = useProjectsStore();
const ctx = useShell();
const now = useNow();

/** Where it happened, in the colour that environment's badge has everywhere: loud for production and staging. */
const TONE: Partial<Record<EnvironmentTag, CommonStatusTone>> = { production: 'danger', staging: 'warning' };

const project = computed(() => projects.active?.project ?? null);

/** The avatar's letters: "You" for you, an agent's name otherwise. */
const initials = (actor: TimelineActor): string =>
  (actor.kind === 'user' ? t('projects.home.lately.you') : actor.name).slice(0, 2).toUpperCase();

const lines = computed(() =>
  activity.events.map((event) => {
    const environment = project.value?.environments.find((e) => e.key === event.environmentKey) ?? null;
    return {
      event,
      initials: initials(event.actor),
      environment,
      tone: (environment && TONE[environment.tag]) ?? 'neutral',
      when: homeAge(event.at, now.value, 'short', {
        now: t('shell.home.age.now'),
        yesterday: t('shell.home.age.yesterday'),
      }),
      full: formatDateTime(event.at),
    };
  }),
);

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
      <li
        v-for="line in lines"
        :key="line.event.id"
        class="flex items-start gap-2.5 px-3 py-2"
        :data-testid="`home.event.${line.event.id}`"
      >
        <CommonAvatar class="size-[26px]" aria-hidden="true">
          <CommonAvatarFallback
            class="text-[10px] font-semibold"
            :class="
              line.event.actor.kind === 'user'
                ? 'bg-primary text-primary-foreground'
                : 'bg-applet-code text-primary-foreground'
            "
            >{{ line.initials }}</CommonAvatarFallback
          >
        </CommonAvatar>
        <div class="min-w-0 flex-1">
          <div class="text-text text-xs font-medium" translate="no">{{ line.event.summary }}</div>
          <div class="mt-1 flex flex-wrap items-center gap-1.5">
            <CommonBadge v-if="line.environment" :tone="line.tone" translate="no">{{
              line.environment.name
            }}</CommonBadge>
            <time class="text-text-3 text-xs" :datetime="line.event.at" :title="line.full">{{
              line.when
            }}</time>
          </div>
        </div>
      </li>
      <li
        v-if="lines.length === 0"
        class="text-text-2 px-3 py-2 text-xs"
        data-testid="home.section.activity.empty"
      >
        {{ t('projects.home.lately.empty') }}
      </li>
    </ol>
  </CommonListCard>
</template>
