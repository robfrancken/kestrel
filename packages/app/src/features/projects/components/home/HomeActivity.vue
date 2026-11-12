<script setup lang="ts">
import type { TimelineEvent } from '@suite/contracts';
import { CommonButton, CommonKbd } from '@suite/ui-kit';
import {
  ArchiveRestore,
  BadgeCheck,
  CircleDot,
  GitBranch,
  Play,
  Rocket,
  ShieldCheck,
  Undo2,
} from '@lucide/vue';
import { computed, type Component } from 'vue';
import { useI18n } from 'vue-i18n';

import EnvironmentBadge from '#app/shared/components/EnvironmentBadge.vue';
import { formatDateTime } from '#app/shared/dates';
import { ICONS } from '#app/shared/icons';
import { homeAge, useNow } from '#app/shell/components/home/age';
import { useShell } from '#app/shell/use-shell';
import { useActivityStore } from '#app/features/projects/stores/activity';
import { showProject } from '#app/features/projects/composables/page';
import { useProjectsStore } from '#app/features/projects/stores/projects';

// Home's Recent activity (home design §3 item 4, approved canvas): the newest events across every Project as a
// timeline, a round icon per kind joined by a hairline: what happened, where (the Project and its environment's pill)
// and when. Hovered or focused, an event says Timeline ↵ instead of when; it opens that Project's Timeline tab.
defineProps<{ navigateAway: () => void }>();
const { t } = useI18n();
const activity = useActivityStore();
const projects = useProjectsStore();
const ctx = useShell();
const now = useNow();

/** The Enter keycap, as the palettes draw it. */
const ENTER = '↵';
const KIND_ICONS: Record<string, Component> = {
  approval: ShieldCheck,
  codeRun: Play,
  structureChange: ICONS.structure,
  deploy: Rocket,
  rollback: Undo2,
  reviewSignOff: BadgeCheck,
  branchRun: GitBranch,
  snapshotRestore: ArchiveRestore,
};

const what = (event: TimelineEvent): string =>
  [
    t(`projects.timeline.kind.${event.kind}`),
    event.outcome ? t(`projects.timeline.outcome.${event.outcome}`) : '',
  ]
    .filter((part) => part !== '')
    .join(' · ');
const rows = computed(() =>
  activity.events.map((event) => {
    const project = projects.byId(event.projectId);
    return {
      event,
      icon: KIND_ICONS[event.kind] ?? CircleDot,
      what: what(event),
      project: project?.name ?? '',
      environment: project?.environments.find((e) => e.key === event.environmentKey) ?? null,
      when: homeAge(event.at, now.value, 'short', {
        now: t('shell.home.age.now'),
        yesterday: t('shell.home.age.yesterday'),
      }),
      full: formatDateTime(event.at),
    };
  }),
);
</script>

<template>
  <div class="border-line bg-surface-1 rounded-xl border py-1.5">
    <ol role="list">
      <li v-for="(row, index) in rows" :key="row.event.id" class="relative">
        <CommonButton
          variant="ghost"
          class="group hover:bg-surface-3 dark:hover:bg-surface-3 grid h-auto w-full grid-cols-[26px_minmax(0,1fr)_auto] items-start gap-[11px] rounded-none px-4 py-2 text-left font-normal whitespace-normal"
          :data-testid="`home.card.event.${row.event.id}`"
          @click="showProject(ctx.pages, row.event.projectId, { timeline: {} })"
        >
          <span
            class="border-line-strong bg-surface-2 text-text-2 group-hover:text-text flex size-[26px] items-center justify-center rounded-full border"
            aria-hidden="true"
            :title="row.what"
            :data-testid="`home.card.event.${row.event.id}.icon`"
            ><component :is="row.icon" class="size-[13px]"
          /></span>
          <span class="flex min-w-0 flex-col gap-1 pt-[3px]">
            <span class="truncate" :title="row.event.summary" translate="no">{{ row.event.summary }}</span>
            <span class="sr-only">{{ row.what }}</span>
            <span class="text-text-3 flex min-w-0 items-center gap-[7px] text-xs">
              <span class="truncate" translate="no">{{ row.project }}</span>
              <EnvironmentBadge
                v-if="row.environment"
                class="h-[18px] px-1.5 text-[calc(var(--suite-ui-font-size)*11/13)]"
                :environment="row.environment.tag"
                :label="row.environment.name"
              />
            </span>
          </span>
          <span class="pt-1 text-xs whitespace-nowrap">
            <time
              class="text-text-3 tabular-nums group-hover:hidden group-focus-visible:hidden"
              :datetime="row.event.at"
              :title="row.full"
              >{{ row.when }}</time
            >
            <span
              class="text-text-2 hidden items-center gap-1.5 group-hover:inline-flex group-focus-visible:inline-flex"
              aria-hidden="true"
              >{{ t('projects.home.activity.timeline') }}<CommonKbd>{{ ENTER }}</CommonKbd></span
            >
          </span>
        </CommonButton>
        <span
          v-if="index < rows.length - 1"
          class="bg-line pointer-events-none absolute top-[calc(var(--spacing)*2+26px)] -bottom-2 left-[calc(var(--spacing)*4+12.5px)] w-px"
          aria-hidden="true"
        />
      </li>
    </ol>
  </div>
</template>
