<script setup lang="ts">
import { computed, onMounted, shallowRef, useTemplateRef } from 'vue';

import { useShell } from '#app/shell/use-shell';
import { attempt } from '../composables/actions';
import { shownProjectId } from '../composables/page';
import { useProjectsStore } from '../stores/projects';
import { useServersStore } from '../stores/servers';
import ProjectList from './ProjectList.vue';
import ProjectOverview from './ProjectOverview.vue';

// The Projects page (UI design pass §1.6, UI-9; it was a dialog): the Project its params name, else every Project. A
// Project that isn't known once the list has loaded shows the list. Escape goes back, as closing the dialog did; other
// windows' changes arrive through `projects.changed`.
const props = defineProps<{ params: unknown }>();
const ctx = useShell();
const store = useProjectsStore();
const servers = useServersStore();
const loaded = shallowRef(false);
const root = useTemplateRef<HTMLElement>('root');

onMounted(async () => {
  root.value?.focus({ preventScroll: true });
  await attempt(ctx, 'projects.error.load', () =>
    Promise.all([store.refresh(ctx.core), servers.refresh(ctx.core)]),
  );
  loaded.value = true;
});

const projectId = computed(() => shownProjectId(props.params));
const project = computed(() => (projectId.value === null ? undefined : store.byId(projectId.value)));

function onEscape(event: KeyboardEvent): void {
  if (!event.defaultPrevented) ctx.pages.back();
}
</script>

<template>
  <div
    ref="root"
    tabindex="-1"
    class="mx-auto flex w-full flex-col px-6 pt-9 pb-12 outline-none sm:px-12"
    :class="project ? 'max-w-[980px]' : 'max-w-[680px]'"
    data-testid="projects.overview"
    @keydown.esc="onEscape"
  >
    <ProjectOverview v-if="project" :key="project.id" :project="project" />
    <ProjectList v-else-if="projectId === null || loaded" />
  </div>
</template>
