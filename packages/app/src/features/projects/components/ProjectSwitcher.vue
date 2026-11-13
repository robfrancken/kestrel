<script setup lang="ts">
import {
  CommonDropdownMenu,
  CommonDropdownMenuContent,
  CommonDropdownMenuItem,
  CommonDropdownMenuLabel,
  CommonDropdownMenuSeparator,
  CommonDropdownMenuTrigger,
} from '@suite/ui-kit';
import { Check, ChevronsUpDown, FolderKanban } from '@lucide/vue';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';
import { manageProjects, openFolderAsProject } from '../composables/actions';
import { useProjectsFlag } from '../composables/flag';
import { useProjectsStore } from '../stores/projects';
import { useProjectsUiStore } from '../stores/ui';
import SwitcherTrigger from './SwitcherTrigger.vue';

// The Project switcher at the top of the app's sidebar (UI design pass §1.1, UI-1; suite integration §5.1): a white
// button showing the Project's name across its full width. Its menu holds only Projects: No Project and the Projects,
// a check on the active one, then Open a project folder… and Manage Projects…. The environment has its own switcher
// just under it (EnvironmentSwitcher.vue). Collapsed (a narrow window), it is an icon with the name in its tooltip.
// Only with labs.projects on.
const props = defineProps<{ collapsed?: boolean }>();
const ctx = useShell();
const flag = useProjectsFlag();
const { t } = useI18n();
const store = useProjectsStore();
const ui = useProjectsUiStore();
/** Before any Project exists, the switcher says there is none yet (board FirstRun), in grey. */
const noneYet = computed(() => store.projects.length === 0);
const name = computed(
  () => store.active?.project.name ?? t(noneYet.value ? 'projects.picker.noneYet' : 'projects.picker.none'),
);
const activeId = computed(() => store.active?.project.id ?? null);
const label = computed(() => t('projects.picker.projectLabel', { name: name.value }));
</script>

<template>
  <CommonDropdownMenu v-if="flag" v-model:open="ui.switcherMenu">
    <CommonDropdownMenuTrigger as-child>
      <SwitcherTrigger
        :collapsed="props.collapsed"
        :tooltip="label"
        :aria-label="label"
        data-testid="projects.picker.trigger"
      >
        <FolderKanban v-if="props.collapsed" class="text-text-2 size-[18px]" aria-hidden="true" />
        <template v-else>
          <span
            class="min-w-0 flex-1 truncate text-left"
            :class="noneYet ? 'text-text-3' : 'font-semibold'"
            :title="name"
            :translate="noneYet ? undefined : 'no'"
            data-testid="projects.switcher.name"
            >{{ name }}</span
          >
          <ChevronsUpDown class="text-text-3 size-3 shrink-0" aria-hidden="true" />
        </template>
      </SwitcherTrigger>
    </CommonDropdownMenuTrigger>
    <CommonDropdownMenuContent
      align="start"
      :side="props.collapsed ? 'right' : 'bottom'"
      class="w-64 max-w-80"
      data-testid="projects.picker.menu"
    >
      <CommonDropdownMenuLabel class="text-text-3 text-xs font-normal">{{
        t('projects.picker.projects')
      }}</CommonDropdownMenuLabel>
      <CommonDropdownMenuItem data-testid="projects.picker.none" @select="store.select(null)">
        <Check class="size-3.5" :class="activeId === null ? '' : 'invisible'" aria-hidden="true" />
        {{ t('projects.picker.none') }}
      </CommonDropdownMenuItem>
      <CommonDropdownMenuItem
        v-for="project in store.projects"
        :key="project.id"
        :disabled="project.missing"
        :title="project.rootPath"
        :data-testid="`projects.picker.project.${project.id}`"
        @select="store.select(project.id)"
      >
        <Check class="size-3.5" :class="activeId === project.id ? '' : 'invisible'" aria-hidden="true" />
        <span class="truncate" translate="no">{{ project.name }}</span>
        <span v-if="project.missing" class="text-muted-foreground ml-auto text-xs">{{
          t('projects.picker.missing')
        }}</span>
      </CommonDropdownMenuItem>
      <CommonDropdownMenuSeparator />
      <CommonDropdownMenuItem data-testid="projects.picker.openFolder" @select="openFolderAsProject(ctx)">
        {{ t('projects.command.open') }}
      </CommonDropdownMenuItem>
      <CommonDropdownMenuItem data-testid="projects.picker.manage" @select="manageProjects(ctx)">
        {{ t('projects.command.manage') }}
      </CommonDropdownMenuItem>
    </CommonDropdownMenuContent>
  </CommonDropdownMenu>
</template>
