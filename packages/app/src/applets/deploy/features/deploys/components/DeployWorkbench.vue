<script setup lang="ts">
import { CommonResizableHandle, CommonResizablePanel, CommonResizablePanelGroup } from '@suite/ui-kit';
import { computed, onUnmounted, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import EmptyState from '#app/shared/components/EmptyState.vue';
import LazyFeatureComponent from '#app/shell/components/LazyFeatureComponent.vue';
import { useShell, useShellInternal } from '#app/shell/use-shell';
import { useWorkspaceStore } from '#app/shell/stores/workspace';
import { useTargetsStore } from '../stores/targets';
import { useDeployUiStore } from '../stores/ui';
import DeployEmpty from './DeployEmpty.vue';
import DeploySheet from './DeploySheet.vue';
import DeploySidebar from './DeploySidebar.vue';
import RunView from './RunView.vue';
import TargetView from './TargetView.vue';

// The deploy applet's whole view (deploy applet design §4.1): the shell renders a later applet only through its welcome
// view, so the workbench lays out its own sidebar (sized and toggled like the shell's, ⌘B, in the applet's saved
// layout), the shown environment or the run opened over it, or a Server's page, and the Deploy sheet. The servers
// feature registers the Server page as the tab type `deploy.server`; the workbench draws it through the registry, as
// the query tab draws other features' result views, so neither feature imports the other.
const { t } = useI18n();
const ctx = useShell();
const workspace = useWorkspaceStore();
const store = useTargetsStore();
const ui = useDeployUiStore();
const layout = computed(() => workspace.layout);
const serverPage = useShellInternal().registry.tabTypes.get('deploy.server') ?? null;
const serverTab = computed(() =>
  ui.server === null
    ? null
    : {
        id: 'deploy.server',
        type: 'deploy.server',
        title: '',
        connectionId: null,
        pinned: false,
        payload: ui.server,
      },
);

function onResize(size: number): void {
  // Splitters report 0 while hidden or before layout (and always in DOM-less tests): keep the saved size.
  if (size > 0) layout.value.sidebarWidth = Math.round(size);
}

// Without a Project in this window: choosing one when any can be chosen (its folder is there), else opening a folder as
// one (UI clarity audit 2, item 21).
const hasProjects = shallowRef(false);
async function readProjects(): Promise<void> {
  if (store.projectId !== null) return;
  const found = await ctx.core.projects.list().catch(() => null);
  hasProjects.value = found?.some((project) => !project.missing) ?? false;
}
watch(
  () => store.projectId,
  () => void readProjects(),
  { immediate: true },
);
onUnmounted(ctx.core.on('projects.changed', () => void readProjects()));
const noProjectCommand = computed(() => (hasProjects.value ? 'projects.switch' : 'projects.open'));
const openProject = (): void => void ctx.commands.execute(noProjectCommand.value).catch(() => undefined);
const showOverview = (): void =>
  void ctx.commands.execute('projects.showOverview', { projectId: store.projectId }).catch(() => undefined);
</script>

<template>
  <div class="flex min-h-0 flex-1" data-testid="deploy.workbench">
    <h1 class="sr-only">{{ t('deploy.fullTitle') }}</h1>
    <CommonResizablePanelGroup direction="horizontal" class="min-h-0 flex-1">
      <template v-if="layout.sidebarWidth > 0">
        <CommonResizablePanel
          id="deploy-sidebar"
          :order="1"
          size-unit="px"
          :default-size="layout.sidebarWidth"
          :min-size="180"
          :max-size="480"
          class="border-line border-r"
          @resize="onResize"
        >
          <DeploySidebar />
        </CommonResizablePanel>
        <CommonResizableHandle class="bg-transparent" data-testid="deploy.sidebar.handle" />
      </template>
      <CommonResizablePanel id="deploy-main" :order="2">
        <div class="flex h-full min-h-0 flex-col">
          <LazyFeatureComponent
            v-if="serverTab && serverPage"
            :key="serverTab.payload.serverId"
            :loader="serverPage.component"
            :component-props="{ tab: serverTab }"
            placeholder
          />
          <!-- Under No project (UI-19) the sidebar lists the Servers in no Project; deploys need a Project. -->
          <DeployEmpty
            v-else-if="store.projectId === null"
            state="noProject"
            :title="t('deploy.empty.noProject')"
            :description="t(hasProjects ? 'deploy.empty.chooseProjectHelp' : 'deploy.empty.noProjectHelp')"
            :action="t(hasProjects ? 'deploy.empty.chooseProject' : 'deploy.empty.openProject')"
            :command-id="noProjectCommand"
            @action="openProject"
          />
          <RunView v-else-if="ui.runId !== null" :key="ui.runId" />
          <TargetView v-else-if="ui.shown" :key="ui.shown.environmentKey" :target="ui.shown" />
          <EmptyState
            v-else-if="store.loadError"
            :title="t('deploy.empty.loadFailed')"
            :error="store.loadError"
            :retry="store.refresh"
            data-testid="deploy.empty.loadFailed"
          />
          <DeployEmpty
            v-else-if="store.loaded"
            state="noEnvironments"
            :title="t('deploy.empty.noEnvironments', { project: store.project?.name ?? '' })"
            :action="t('deploy.empty.showOverview')"
            command-id="projects.showOverview"
            @action="showOverview"
          />
        </div>
      </CommonResizablePanel>
    </CommonResizablePanelGroup>
    <DeploySheet />
  </div>
</template>
