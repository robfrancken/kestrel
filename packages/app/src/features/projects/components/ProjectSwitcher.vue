<script setup lang="ts">
import {
  CommonDropdownMenu,
  CommonDropdownMenuContent,
  CommonDropdownMenuGroup,
  CommonDropdownMenuItem,
  CommonDropdownMenuLabel,
  CommonDropdownMenuSeparator,
  CommonDropdownMenuTrigger,
} from '@suite/ui-kit';
import { Check, ChevronsUpDown, FolderKanban } from '@lucide/vue';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import ConnectionColorDot from '#app/shared/components/ConnectionColorDot.vue';
import { useShell } from '#app/shell/use-shell';
import { manageProjects, openFolderAsProject } from '../composables/actions';
import { useProjectsFlag } from '../composables/flag';
import { showProject } from '../composables/page';
import { useProjectsStore } from '../stores/projects';
import { useProjectsUiStore } from '../stores/ui';
import SwitcherTrigger from './SwitcherTrigger.vue';

// The Project switcher at the top of the app's sidebar (UI design pass §1.1, UI-1; suite integration §5.1): a white
// button showing "<Project> · <environment>", with the environment's colour as a small dot, the one place the sidebar
// uses colour. Its menu holds what the title bar's Project and environment pickers held: No Project, the Projects,
// Open folder as Project… and Manage Projects…, then the active Project's environments and Edit environments….
// Collapsed (a narrow window), it is an icon with the same words in its tooltip. Only with labs.projects on.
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
const environment = computed(() => store.active?.environment ?? null);
/** The active environment's tag, in words: the dot shows it only as a colour. */
const tagName = computed(() => (environment.value ? t(`shell.environment.${environment.value.tag}`) : ''));
const label = computed(() =>
  environment.value
    ? t('projects.picker.switcherLabel', {
        name: name.value,
        environment: environment.value.name,
        tag: tagName.value,
      })
    : t('projects.picker.projectLabel', { name: name.value }),
);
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
        <template v-if="props.collapsed">
          <span class="relative">
            <FolderKanban class="text-text-2 size-[18px]" aria-hidden="true" />
            <ConnectionColorDot
              v-if="environment"
              class="ring-surface-2 absolute -right-1 -bottom-1 size-2 ring-2"
              :color="null"
              :environment="environment.tag"
            />
          </span>
        </template>
        <template v-else>
          <ConnectionColorDot
            v-if="environment"
            class="size-2"
            :color="null"
            :environment="environment.tag"
          />
          <span class="min-w-0 flex-1 truncate text-left">
            <span
              :class="noneYet ? 'text-text-3' : 'font-semibold'"
              :translate="noneYet ? undefined : 'no'"
              data-testid="projects.switcher.name"
              >{{ name }}</span
            >
            <span
              v-if="environment"
              class="text-text-3"
              translate="no"
              data-testid="projects.switcher.environment"
              >{{ ` · ${environment.name}` }}</span
            >
          </span>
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
      <template v-if="store.active">
        <CommonDropdownMenuSeparator />
        <CommonDropdownMenuGroup data-testid="projects.environment.menu">
          <CommonDropdownMenuLabel class="text-text-3 text-xs font-normal">{{
            t('projects.picker.environments')
          }}</CommonDropdownMenuLabel>
          <CommonDropdownMenuItem
            v-for="item in store.active.project.environments"
            :key="item.key"
            :data-testid="`projects.environment.${item.key}`"
            @select="store.selectEnvironment(item.key)"
          >
            <Check
              class="size-3.5"
              :class="store.active.environment.key === item.key ? '' : 'invisible'"
              aria-hidden="true"
            />
            <ConnectionColorDot class="size-2" :color="null" :environment="item.tag" />
            <span class="truncate" translate="no">{{ item.name }}</span>
            <span class="text-muted-foreground ml-auto text-xs">{{
              t(`shell.environment.${item.tag}`)
            }}</span>
          </CommonDropdownMenuItem>
          <CommonDropdownMenuItem
            data-testid="projects.environment.edit"
            @select="store.active && showProject(ctx.pages, store.active.project.id, { environments: true })"
          >
            {{ t('projects.command.editEnvironments') }}
          </CommonDropdownMenuItem>
        </CommonDropdownMenuGroup>
      </template>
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
