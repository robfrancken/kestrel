<script setup lang="ts">
import type { Project } from '@suite/contracts';
import { shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import EnvironmentBadge from '#app/shared/components/EnvironmentBadge.vue';
import HomeCard from '#app/shell/components/home/HomeCard.vue';
import HomeCards from '#app/shell/components/home/HomeCards.vue';
import { useShell } from '#app/shell/use-shell';
import { useProjectsStore } from '#app/features/projects/stores/projects';
import { useProjectsUiStore } from '#app/features/projects/stores/ui';

// Home's Projects section (home design §3 item 1): each Project with its folder, its environments and how many
// databases and Servers they link. A card opens the Project overview over Home; the window's Project is marked.
defineProps<{ navigateAway: () => void }>();
const ctx = useShell();
const { t } = useI18n();
const store = useProjectsStore();
const ui = useProjectsUiStore();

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

const countText = (c: Counts): string =>
  t('projects.home.projects.counts', {
    databases: t('projects.home.projects.databases', { count: c.databases }, c.databases),
    servers: t('projects.home.projects.servers', { count: c.servers }, c.servers),
  });
const isActive = (project: Project): boolean => store.active?.project.id === project.id;
</script>

<template>
  <HomeCards>
    <HomeCard
      v-for="project in store.projects"
      :key="project.id"
      :testid="`home.card.project.${project.id}`"
      :active="isActive(project)"
      @click="ui.showOverview(project.id)"
    >
      <span class="flex min-w-0 items-center gap-2">
        <span class="truncate font-semibold" :title="project.name">{{ project.name }}</span>
        <span v-if="isActive(project)" class="text-accent-strong ml-auto shrink-0 text-xs font-medium">{{
          t('projects.home.projects.active')
        }}</span>
      </span>
      <span class="text-text-2 truncate font-mono text-xs" :title="project.rootPath">{{
        project.rootPath
      }}</span>
      <span class="flex flex-wrap gap-1">
        <EnvironmentBadge
          v-for="environment in project.environments"
          :key="environment.key"
          :environment="environment.tag"
          :label="environment.name"
        />
      </span>
      <span
        v-if="project.missing"
        class="text-warning text-xs"
        :data-testid="`home.card.project.${project.id}.missing`"
        >{{ t('projects.picker.missing') }}</span
      >
      <span
        v-else-if="counts[project.id]"
        class="text-text-2 text-xs"
        :data-testid="`home.card.project.${project.id}.counts`"
        >{{ countText(counts[project.id]!) }}</span
      >
    </HomeCard>
  </HomeCards>
</template>
