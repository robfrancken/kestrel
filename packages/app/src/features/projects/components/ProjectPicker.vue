<script setup lang="ts">
import {
  CommonDropdownMenu,
  CommonDropdownMenuContent,
  CommonDropdownMenuItem,
  CommonDropdownMenuSeparator,
  CommonDropdownMenuTrigger,
} from '@suite/ui-kit';
import { Check, FolderKanban } from '@lucide/vue';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';
import { manageProjects, openFolderAsProject } from '../composables/actions';
import { useProjectsFlag } from '../composables/flag';
import { useProjectsStore } from '../stores/projects';
import { useProjectsUiStore } from '../stores/ui';
import PickerTrigger from './PickerTrigger.vue';

// The Project picker (suite integration §5.1): No project, the Projects, Open folder as Project… and Manage Projects….
// The title bar always shows; the picker only with labs.projects on.
const ctx = useShell();
const flag = useProjectsFlag();
const { t } = useI18n();
const store = useProjectsStore();
const ui = useProjectsUiStore();
const label = computed(() => store.active?.project.name ?? t('projects.picker.none'));
const activeId = computed(() => store.active?.project.id ?? null);
</script>

<template>
  <CommonDropdownMenu v-if="flag" v-model:open="ui.projectMenu">
    <CommonDropdownMenuTrigger as-child>
      <PickerTrigger
        :label="label"
        :tooltip="t('projects.picker.projectTooltip', { name: label })"
        :aria-label="t('projects.picker.projectLabel', { name: label })"
        data-testid="projects.picker.trigger"
      >
        <FolderKanban class="text-text-2 size-3.5 shrink-0" aria-hidden="true" />
      </PickerTrigger>
    </CommonDropdownMenuTrigger>
    <CommonDropdownMenuContent align="start" class="max-w-80" data-testid="projects.picker.menu">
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
        <span class="truncate">{{ project.name }}</span>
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
