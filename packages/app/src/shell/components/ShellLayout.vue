<script setup lang="ts">
import { CommonResizableHandle, CommonResizablePanel, CommonResizablePanelGroup } from '@suite/ui-kit';
import { computed } from 'vue';

import { useShellInternal } from '../use-shell';
import PanelHost from './PanelHost.vue';
import SidebarHost from './SidebarHost.vue';
import StatusBar from './StatusBar.vue';
import TabContent from './TabContent.vue';
import TabStrip from './TabStrip.vue';

// The connection workspace (spec 03 §4, design-language design §3 item 3): the sidebar on the frame, and everything
// right of it (tabs, tab content, the bottom and right panels) on one inset surface with a hairline border and the
// panel radius at its top corners. The centre and right panels draw that surface between them, so all three splitters
// stay in one group (a nested group measures nothing before its first layout and loses the right panel's saved px
// width). Sizes are px and saved in WorkspaceState.layout.
const shell = useShellInternal();
const layout = computed(() => shell.workspace.layout);
/** Nothing left of the inset surface (no rail, no sidebar): it keeps a gap from the window's edge. */
const flush = computed(() => shell.registry.applets.length <= 1 && layout.value.sidebarWidth <= 0);
const INSET = 'bg-surface-2 border-line border-t';
const CORNER_LEFT = 'border-l rounded-tl-[var(--suite-radius-panel)]';
const CORNER_RIGHT = 'border-r rounded-tr-[var(--suite-radius-panel)]';
const store = (apply: (size: number) => void) => (size: number) => {
  // Splitters report 0 while hidden or before layout (and always in DOM-less tests): keep the saved size.
  if (size > 0) apply(Math.round(size));
};
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col" data-testid="shell.workspace">
    <div class="flex min-h-0 flex-1 pr-[10px]" :class="{ 'pl-[10px]': flush }">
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
          <!-- The inset surface's own border is the line; the handle only takes the drag. -->
          <CommonResizableHandle class="bg-transparent" data-testid="shell.sidebar.handle" />
        </template>
        <CommonResizablePanel
          id="shell-center"
          :order="2"
          :class="[INSET, CORNER_LEFT, layout.rightPanel.open ? '' : CORNER_RIGHT]"
          data-testid="shell.inset"
        >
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
            :order="3"
            size-unit="px"
            :default-size="layout.rightPanel.width"
            :min-size="200"
            :class="[INSET, CORNER_RIGHT]"
            data-testid="shell.inset.right"
            @resize="store((size) => (layout.rightPanel.width = size))($event)"
          >
            <PanelHost location="right" />
          </CommonResizablePanel>
        </template>
      </CommonResizablePanelGroup>
    </div>
    <StatusBar />
  </div>
</template>
