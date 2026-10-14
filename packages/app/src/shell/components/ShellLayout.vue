<script setup lang="ts">
import { CommonResizableHandle, CommonResizablePanel, CommonResizablePanelGroup } from '@suite/ui-kit';
import { computed } from 'vue';

import { useShellInternal } from '../use-shell';
import InsetPanel from './InsetPanel.vue';
import PanelHost from './PanelHost.vue';
import SidebarHost from './SidebarHost.vue';
import StatusBar from './StatusBar.vue';
import TabContent from './TabContent.vue';
import TabStrip from './TabStrip.vue';

// The connection workspace (spec 03 §4, design-language design §3 item 3): the sidebar on the frame, and everything
// right of it (tabs, tab content, the bottom and right panels) on one inset panel. Sizes are px and saved in
// WorkspaceState.layout.
const shell = useShellInternal();
const layout = computed(() => shell.workspace.layout);
const flush = computed(() => shell.registry.applets.length <= 1 && layout.value.sidebarWidth <= 0);
const store = (apply: (size: number) => void) => (size: number) => {
  // Splitters report 0 while hidden or before layout (and always in DOM-less tests): keep the saved size.
  if (size > 0) apply(Math.round(size));
};
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col" data-testid="shell.workspace">
    <CommonResizablePanelGroup direction="horizontal" class="min-h-0 flex-1">
      <template v-if="layout.sidebarWidth > 0">
        <CommonResizablePanel
          id="shell-sidebar"
          :order="1"
          size-unit="px"
          :default-size="layout.sidebarWidth"
          :min-size="180"
          :max-size="480"
          @resize="store((size) => (layout.sidebarWidth = size))($event)"
        >
          <SidebarHost />
        </CommonResizablePanel>
        <!-- The inset panel's own border is the line; the handle only takes the drag. -->
        <CommonResizableHandle class="bg-transparent" data-testid="shell.sidebar.handle" />
      </template>
      <CommonResizablePanel id="shell-inset" :order="2" class="flex">
        <InsetPanel :flush="flush">
          <CommonResizablePanelGroup direction="horizontal">
            <CommonResizablePanel id="shell-center" :order="1">
              <CommonResizablePanelGroup direction="vertical">
                <CommonResizablePanel id="shell-main" :order="1">
                  <div class="flex h-full min-h-0 flex-col">
                    <TabStrip />
                    <TabContent />
                  </div>
                </CommonResizablePanel>
                <template v-if="layout.bottomPanel.open">
                  <CommonResizableHandle data-testid="shell.panel.bottom.handle" />
                  <CommonResizablePanel
                    id="shell-bottom"
                    :order="2"
                    size-unit="px"
                    :default-size="layout.bottomPanel.height"
                    :min-size="80"
                    @resize="store((size) => (layout.bottomPanel.height = size))($event)"
                  >
                    <PanelHost location="bottom" />
                  </CommonResizablePanel>
                </template>
              </CommonResizablePanelGroup>
            </CommonResizablePanel>
            <template v-if="layout.rightPanel.open">
              <CommonResizableHandle data-testid="shell.panel.right.handle" />
              <CommonResizablePanel
                id="shell-right"
                :order="2"
                size-unit="px"
                :default-size="layout.rightPanel.width"
                :min-size="200"
                @resize="store((size) => (layout.rightPanel.width = size))($event)"
              >
                <PanelHost location="right" />
              </CommonResizablePanel>
            </template>
          </CommonResizablePanelGroup>
        </InsetPanel>
      </CommonResizablePanel>
    </CommonResizablePanelGroup>
    <StatusBar />
  </div>
</template>
