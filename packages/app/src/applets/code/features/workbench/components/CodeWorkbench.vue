<script setup lang="ts">
import { CommonResizableHandle, CommonResizablePanel, CommonResizablePanelGroup } from '@suite/ui-kit';
import { computed, onBeforeUnmount, watch, watchEffect } from 'vue';
import { useI18n } from 'vue-i18n';

import ConnectionPicker from '#app/shared/connection-pick/ConnectionPicker.vue';
import { useWorkspaceStore } from '#app/shell/stores/workspace';
import { useWorkbenchTabsStore } from '../stores/tabs';
import { useWorkbenchUiStore } from '../stores/ui';
import PastRunsView from './PastRunsView.vue';
import RunView from './RunView.vue';
import ScratchpadSidebar from './ScratchpadSidebar.vue';
import ScratchpadTab from './ScratchpadTab.vue';
import TargetDialog from './TargetDialog.vue';
import WelcomeView from './WelcomeView.vue';
import WorkbenchTabs from './WorkbenchTabs.vue';

// The code applet's whole view (run-code design §6): the shell renders a later applet only through its welcome view,
// so the workbench lays out its own sidebar (sized and toggled like the shell's, ⌘B, in the applet's saved layout),
// its tab strip, and Past runs, the open scratchpad, a stored run, or the view for nothing open.
const { t } = useI18n();
const workspace = useWorkspaceStore();
const tabs = useWorkbenchTabsStore();
const ui = useWorkbenchUiStore();
const layout = computed(() => workspace.layout);
// Past runs gives way to whatever tab is shown next.
watch(
  () => tabs.activeId,
  () => (ui.pastRuns = false),
);
// The title bar names what the pane shows, as it does the shell's tabs: Past runs, or the front tab's scratchpad.
watchEffect(() => {
  const front = tabs.active ?? tabs.activeRun;
  workspace.setAppletTab(
    'code',
    ui.pastRuns
      ? { text: t('code.pastRuns.title'), name: false }
      : front
        ? { text: front.title, name: true }
        : null,
  );
});
onBeforeUnmount(() => workspace.setAppletTab('code', null));

function onResize(size: number): void {
  // Splitters report 0 while hidden or before layout (and always in DOM-less tests): keep the saved size.
  if (size > 0) layout.value.sidebarWidth = Math.round(size);
}
</script>

<template>
  <div class="flex min-h-0 flex-1" data-testid="code.workbench">
    <h1 class="sr-only">{{ t('code.fullTitle') }}</h1>
    <CommonResizablePanelGroup direction="horizontal" class="min-h-0 flex-1">
      <template v-if="layout.sidebarWidth > 0">
        <CommonResizablePanel
          id="code-sidebar"
          :order="1"
          size-unit="px"
          :default-size="layout.sidebarWidth"
          :min-size="180"
          :max-size="480"
          class="border-line border-r"
          @resize="onResize"
        >
          <ScratchpadSidebar />
        </CommonResizablePanel>
        <CommonResizableHandle class="bg-transparent" data-testid="code.sidebar.handle" />
      </template>
      <CommonResizablePanel id="code-main" :order="2">
        <div class="@container flex h-full min-h-0 flex-col">
          <WorkbenchTabs v-if="tabs.strip.length > 0" />
          <PastRunsView v-if="ui.pastRuns" />
          <ScratchpadTab v-else-if="tabs.active" :key="tabs.active.id" :tab="tabs.active" />
          <RunView v-else-if="tabs.activeRun" :key="tabs.activeRun.id" :run-id="tabs.activeRun.runId" />
          <WelcomeView v-else />
        </div>
      </CommonResizablePanel>
    </CommonResizablePanelGroup>
    <TargetDialog />
    <ConnectionPicker
      :request="ui.connectionPicker?.request ?? null"
      testid="code.picker"
      @answer="(pick) => ui.connectionPicker?.resolve(pick)"
    />
  </div>
</template>
