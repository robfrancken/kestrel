<script setup lang="ts">
import { CommonResizableHandle, CommonResizablePanel, CommonResizablePanelGroup } from '@suite/ui-kit';
import { computed } from 'vue';

import { useShellInternal } from '../use-shell';
import PanelHost from './PanelHost.vue';
import SidebarHost from './SidebarHost.vue';
import SplitView from '../split/SplitView.vue';

// The connection workspace (spec 03 §4), inside the content panel (UI design pass, UI-1): the sidebar, then the panes
// with their tabs and content (WP 5.14) and the bottom and right panels, with hairlines between them. All three
// splitters stay in one group (a nested group measures nothing before its first layout and loses the right panel's
// saved px width). Sizes are px and saved in WorkspaceState.layout.
const shell = useShellInternal();
const layout = computed(() => shell.workspace.layout);
const store = (apply: (size: number) => void) => (size: number) => {
  // Splitters report 0 while hidden or before layout (and always in DOM-less tests): keep the saved size.
  if (size > 0) apply(Math.round(size));
};
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col" data-testid="shell.workspace">
    <div class="flex min-h-0 flex-1">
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
          <!-- The centre's own border is the line; the handle only takes the drag. -->
          <CommonResizableHandle class="bg-transparent" data-testid="shell.sidebar.handle" />
        </template>
        <CommonResizablePanel
          id="shell-center"
          :order="2"
          :class="layout.sidebarWidth > 0 ? 'border-line-faint border-s' : ''"
          data-testid="shell.inset"
        >
          <CommonResizablePanelGroup direction="vertical">
            <CommonResizablePanel id="shell-main" :order="1">
              <SplitView />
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
          <CommonResizableHandle class="bg-transparent" data-testid="shell.panel.right.handle" />
          <CommonResizablePanel
            id="shell-right"
            :order="3"
            size-unit="px"
            :default-size="layout.rightPanel.width"
            :min-size="200"
            class="border-line-faint border-s"
            data-testid="shell.inset.right"
            @resize="store((size) => (layout.rightPanel.width = size))($event)"
          >
            <PanelHost location="right" />
          </CommonResizablePanel>
        </template>
      </CommonResizablePanelGroup>
    </div>
  </div>
</template>
