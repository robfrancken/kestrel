<script setup lang="ts">
import type { Project } from '@suite/contracts';
import { CommonButton } from '@suite/ui-kit';
import { Code, Database, History, MonitorCheck, Server, TriangleAlert } from '@lucide/vue';
import { shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import EnvironmentBadge from '#app/shared/components/EnvironmentBadge.vue';
import { formatDateTime } from '#app/shared/dates';
import { homeAge, useNow } from '#app/shell/components/home/age';
import HomeCard from '#app/shell/components/home/HomeCard.vue';
import HomeCards from '#app/shell/components/home/HomeCards.vue';
import { useShell } from '#app/shell/use-shell';
import { locateFolder } from '#app/features/projects/composables/actions';
import { useActivityStore } from '#app/features/projects/stores/activity';
import { useProjectsStore } from '#app/features/projects/stores/projects';
import { useProjectsUiStore } from '#app/features/projects/stores/ui';

// Home's Projects section (home design §3 item 1, approved canvas): a card per Project with its monogram, folder and
// environments, how many databases and Servers they link, and when it last had activity. A card opens the Project
// overview over Home; the window's Project is marked Active. Hovered or focused, a card offers Use in this window (the
// switch, which the card itself isn't; UI clarity audit 2, item 20), Open in editor and the Timeline. A Project whose
// folder is gone says so, and its card locates the folder.
defineProps<{ navigateAway: () => void }>();
const ctx = useShell();
const { t } = useI18n();
const store = useProjectsStore();
const activity = useActivityStore();
const ui = useProjectsUiStore();
const now = useNow();

interface Counts {
  databases: number;
  servers: number;
}
const counts = shallowRef<Record<string, Counts>>({});

/** Distinct linked connections and Servers across the Project's environments; null when one can't be resolved. */
async function countLinks(project: Project): Promise<Counts | null> {
  try {
    const resolved = await Promise.all(
      project.environments.map((e) =>
        ctx.core.projects.resolve({ projectId: project.id, environmentKey: e.key }),
      ),
    );
    const links = resolved.flatMap((r) => r.links);
    const distinct = (applet: string, kind: string): number =>
      new Set(links.filter((l) => l.applet === applet && l.kind === kind).map((l) => l.targetId)).size;
    return { databases: distinct('database', 'connection'), servers: distinct('shared', 'server') };
  } catch {
    return null;
  }
}

let generation = 0;
async function load(): Promise<void> {
  const mine = ++generation;
  const found = await Promise.all(store.projects.map(async (p) => [p.id, await countLinks(p)] as const));
  if (mine !== generation) return;
  counts.value = Object.fromEntries(found.filter((entry): entry is [string, Counts] => entry[1] !== null));
}
watch(
  () => [store.projects, store.revision],
  () => void load(),
  { immediate: true },
);

const isActive = (project: Project): boolean => store.active?.project.id === project.id;
/** The name's first letter, for the card's tile. */
const monogram = (project: Project): string => ([...project.name.trim()][0] ?? '').toLocaleUpperCase();
const lastActivity = (project: Project): string | null => {
  const at = activity.latest[project.id];
  return at
    ? homeAge(at, now.value, 'long', {
        now: t('shell.home.age.now'),
        yesterday: t('shell.home.age.yesterday'),
      })
    : null;
};

function open(project: Project): void {
  if (project.missing) void locateFolder(ctx, project.id);
  else ui.showOverview(project.id);
}
/** Makes it this window's Project, as the Project picker does. */
function use(project: Project): void {
  void ctx.commands.execute('projects.switch', { projectId: project.id }).catch(() => undefined);
}
function openInEditor(project: Project): void {
  void ctx.commands
    .execute('shell.openInEditor', { projectId: project.id, payload: { path: project.rootPath } })
    .catch(() => undefined);
}
</script>

<template>
  <HomeCards>
    <HomeCard
      v-for="project in store.projects"
      :key="project.id"
      :testid="`home.card.project.${project.id}`"
      :active="isActive(project)"
      :title="
        t(project.missing ? 'projects.home.projects.locateTip' : 'projects.home.projects.overviewTip', {
          name: project.name,
        })
      "
      @click="open(project)"
    >
      <span class="flex min-w-0 items-center gap-[11px]">
        <span
          class="border-line bg-surface-3 flex size-[30px] shrink-0 items-center justify-center rounded-sm border font-mono text-xs font-semibold"
          :class="project.missing ? 'text-text-3' : 'text-text'"
          aria-hidden="true"
          translate="no"
          :data-testid="`home.card.project.${project.id}.monogram`"
          >{{ monogram(project) }}</span
        >
        <span class="flex min-w-0 flex-1 flex-col gap-px">
          <span
            class="truncate text-[calc(var(--suite-ui-font-size)*14/13)] font-semibold tracking-[-0.01em]"
            :class="project.missing ? 'text-text-2' : ''"
            :title="project.name"
            translate="no"
            >{{ project.name }}</span
          >
          <span
            class="text-text-3 truncate font-mono text-[calc(var(--suite-ui-font-size)*11.5/13)]"
            :class="project.missing ? 'line-through' : ''"
            :title="project.rootPath"
            translate="no"
            >{{ project.rootPath }}</span
          >
        </span>
        <span
          v-if="isActive(project)"
          class="border-line-strong text-text-2 text-caption inline-flex h-[20px] shrink-0 items-center rounded-md border px-[7px] font-medium group-focus-within/card:invisible group-hover/card:invisible"
          >{{ t('projects.home.projects.active') }}</span
        >
      </span>
      <span
        v-if="project.missing"
        class="text-warning flex items-center gap-[7px] text-xs"
        :data-testid="`home.card.project.${project.id}.missing`"
        ><TriangleAlert class="size-[13px]" aria-hidden="true" />{{
          t('projects.home.projects.missing')
        }}</span
      >
      <span v-else class="flex flex-wrap gap-1.5">
        <EnvironmentBadge
          v-for="environment in project.environments"
          :key="environment.key"
          :environment="environment.tag"
          :label="environment.name"
        />
      </span>
      <span
        v-if="project.missing || counts[project.id] || lastActivity(project)"
        class="border-line-faint text-text-3 flex min-w-0 items-center gap-4 border-t pt-[11px] text-xs"
      >
        <span v-if="project.missing" class="text-text-2 font-medium">{{
          t('projects.home.projects.locate')
        }}</span>
        <span
          v-else-if="counts[project.id]"
          class="flex min-w-0 items-center gap-4"
          :data-testid="`home.card.project.${project.id}.counts`"
        >
          <span class="inline-flex items-center gap-1.5"
            ><Database class="size-[13px]" aria-hidden="true" />{{
              t('projects.home.projects.databases', counts[project.id]!.databases)
            }}</span
          >
          <span class="inline-flex items-center gap-1.5"
            ><Server class="size-[13px]" aria-hidden="true" />{{
              t('projects.home.projects.servers', counts[project.id]!.servers)
            }}</span
          >
        </span>
        <time
          v-if="activity.latest[project.id]"
          class="ml-auto shrink-0 tabular-nums"
          :datetime="activity.latest[project.id]"
          :title="formatDateTime(activity.latest[project.id]!)"
          :data-testid="`home.card.project.${project.id}.last`"
          >{{ lastActivity(project) }}</time
        >
      </span>
      <template #actions>
        <CommonButton
          v-if="!project.missing && !isActive(project)"
          variant="outline"
          size="icon-sm"
          class="bg-surface-2 dark:bg-surface-2 size-[26px]"
          :aria-label="t('projects.home.projects.use')"
          :title="t('projects.home.projects.useTip', { name: project.name })"
          :data-testid="`home.card.project.${project.id}.use`"
          @click="use(project)"
          ><MonitorCheck class="size-[13px]" aria-hidden="true"
        /></CommonButton>
        <CommonButton
          v-if="!project.missing"
          variant="outline"
          size="icon-sm"
          class="bg-surface-2 dark:bg-surface-2 size-[26px]"
          :aria-label="t('projects.home.projects.openInEditor')"
          :title="t('projects.home.projects.openInEditorTip', { name: project.name })"
          :data-testid="`home.card.project.${project.id}.editor`"
          @click="openInEditor(project)"
          ><Code class="size-[13px]" aria-hidden="true"
        /></CommonButton>
        <CommonButton
          variant="outline"
          size="icon-sm"
          class="bg-surface-2 dark:bg-surface-2 size-[26px]"
          :aria-label="t('projects.home.projects.timeline')"
          :title="t('projects.home.projects.timelineTip', { name: project.name })"
          :data-testid="`home.card.project.${project.id}.timeline`"
          @click="ui.showTimeline(project.id, {})"
          ><History class="size-[13px]" aria-hidden="true"
        /></CommonButton>
      </template>
    </HomeCard>
  </HomeCards>
</template>
