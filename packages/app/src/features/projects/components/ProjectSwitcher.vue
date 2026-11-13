<script setup lang="ts">
import {
  CommonBadge,
  CommonDropdownMenu,
  CommonDropdownMenuContent,
  CommonDropdownMenuItem,
  CommonDropdownMenuLabel,
  CommonDropdownMenuSeparator,
  CommonDropdownMenuTrigger,
  CommonIconTile,
  CommonInput,
} from '@suite/ui-kit';
import { Check, ChevronsUpDown, Folder, FolderKanban, FolderOpen, Inbox, Settings2 } from '@lucide/vue';
import { computed, shallowRef, watch } from 'vue';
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
// Only with labs.projects on. v2 (board ShellProject): "Find a project" on top; each Project with a folder tile, its
// environments' dots, a tick on the active one and a "File error" badge where its project file has one; then No
// project ("loose things"), Open a project folder… and Manage projects with their icons.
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
/** "Find a project": the Projects whose name holds what is typed; cleared each time the menu opens. */
const query = shallowRef('');
watch(
  () => ui.switcherMenu,
  (open) => open && (query.value = ''),
);
const shown = computed(() => {
  const text = query.value.trim().toLowerCase();
  return text === '' ? store.projects : store.projects.filter((p) => p.name.toLowerCase().includes(text));
});
/** Typing goes to the field, not the menu's type-ahead; arrows, Enter and Escape still move through the menu. */
const MENU_KEYS = new Set(['ArrowDown', 'ArrowUp', 'Escape', 'Tab']);
const keepTyping = (event: KeyboardEvent): void => {
  if (!MENU_KEYS.has(event.key)) event.stopPropagation();
};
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
      class="w-72 max-w-80"
      data-testid="projects.picker.menu"
    >
      <div class="p-1">
        <CommonInput
          v-model="query"
          type="search"
          :placeholder="t('projects.picker.find')"
          :aria-label="t('projects.picker.find')"
          class="h-8"
          data-testid="projects.picker.find"
          @keydown="keepTyping"
        />
      </div>
      <CommonDropdownMenuLabel class="sr-only">{{ t('projects.picker.projects') }}</CommonDropdownMenuLabel>
      <CommonDropdownMenuItem
        v-for="project in shown"
        :key="project.id"
        :disabled="project.missing"
        :title="project.rootPath"
        class="gap-2.5"
        :data-testid="`projects.picker.project.${project.id}`"
        @select="store.select(project.id)"
      >
        <CommonIconTile :size="30"><Folder aria-hidden="true" /></CommonIconTile>
        <span class="min-w-0 flex-1 truncate font-medium" translate="no">{{ project.name }}</span>
        <span class="flex shrink-0 gap-1" aria-hidden="true">
          <span
            v-for="environment in project.environments"
            :key="environment.key"
            class="size-1.5 rounded-full"
            :style="{ background: `var(--env-${environment.tag})` }"
          />
        </span>
        <CommonBadge v-if="project.missing" tone="neutral" :dot="false">{{
          t('projects.picker.missing')
        }}</CommonBadge>
        <CommonBadge
          v-else-if="project.fileState === 'invalid'"
          tone="danger"
          :data-testid="`projects.picker.project.${project.id}.fileError`"
          >{{ t('projects.picker.fileError') }}</CommonBadge
        >
        <Check
          class="size-3.5 shrink-0"
          :class="activeId === project.id ? '' : 'invisible'"
          aria-hidden="true"
        />
      </CommonDropdownMenuItem>
      <CommonDropdownMenuSeparator />
      <CommonDropdownMenuItem class="gap-2.5" data-testid="projects.picker.none" @select="store.select(null)">
        <CommonIconTile :size="30"><Inbox aria-hidden="true" /></CommonIconTile>
        <span class="min-w-0 flex-1 truncate">{{ t('projects.picker.none') }}</span>
        <span class="text-text-3 text-xs">{{ t('projects.picker.noneHint') }}</span>
        <Check class="size-3.5 shrink-0" :class="activeId === null ? '' : 'invisible'" aria-hidden="true" />
      </CommonDropdownMenuItem>
      <CommonDropdownMenuSeparator />
      <CommonDropdownMenuItem data-testid="projects.picker.openFolder" @select="openFolderAsProject(ctx)">
        <FolderOpen aria-hidden="true" />{{ t('projects.command.open') }}
      </CommonDropdownMenuItem>
      <CommonDropdownMenuItem data-testid="projects.picker.manage" @select="manageProjects(ctx)">
        <Settings2 aria-hidden="true" />{{ t('projects.command.manage') }}
      </CommonDropdownMenuItem>
    </CommonDropdownMenuContent>
  </CommonDropdownMenu>
</template>
