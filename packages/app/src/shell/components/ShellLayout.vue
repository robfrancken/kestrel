<script setup lang="ts">
import { CommonResizableHandle, CommonResizablePanel, CommonResizablePanelGroup } from '@suite/ui-kit';
import { useElementSize } from '@vueuse/core';
import { computed, nextTick, shallowRef, useTemplateRef, watch } from 'vue';

import { fitSides, RIGHT_MIN, SIDEBAR_MAX, SIDEBAR_MIN, sideMax } from '../side-fit';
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

// UI hunt 4 (#5): when a side panel comes or goes, the group lays itself out again from each panel's size at mount,
// so opening the right panel snapped a dragged sidebar back (and the reverse), and that size was saved. A side
// panel's width is saved only while the user resizes it, by dragging a handle or with its arrow keys; any other change
// puts the saved width back: the width that fits (side-fit.ts, hunt 5 F10), which is the saved one unless the window is
// too narrow to keep the centre usable beside it.
type Resizable = { resize(size: number): void };
const sidebarPanel = useTemplateRef<Resizable>('sidebarPanel');
const rightPanel = useTemplateRef<Resizable>('rightPanel');
let byUser = false;
const held = shallowRef(false);
const dragging = (on: boolean): void => {
  byUser = on;
  held.value = on;
};
/** A handle's arrow keys resize in the same keydown, so the flag lasts that event only. */
const keyed = (): void => {
  byUser = true;
  queueMicrotask(() => (byUser = false));
};
const workspace = useTemplateRef<HTMLElement>('workspace');
const { width } = useElementSize(workspace);
const fitted = computed(() =>
  fitSides(
    width.value,
    { open: layout.value.sidebarWidth > 0, saved: layout.value.sidebarWidth, min: SIDEBAR_MIN },
    { open: layout.value.rightPanel.open, saved: layout.value.rightPanel.width, min: RIGHT_MIN },
  ),
);
// The widest each side panel can be dragged. Fixed while a handle is held: a changed limit makes the splitter lay itself
// out again, which drops the drag.
const maxes = computed<{ sidebar?: number; right?: number }>((before) =>
  held.value && before
    ? before
    : {
        sidebar: sideMax(width.value, fitted.value.right, SIDEBAR_MIN, SIDEBAR_MAX),
        right: sideMax(width.value, fitted.value.sidebar, RIGHT_MIN),
      },
);
const side =
  (target: () => number, save: (size: number) => void, panel: () => Resizable | null) =>
  (size: number): void => {
    if (size <= 0) return;
    const shown = Math.round(size);
    if (byUser) save(shown);
    else if (Math.abs(shown - target()) > 1) void nextTick(() => panel()?.resize(target()));
  };
const sidebarResized = side(
  () => fitted.value.sidebar,
  (size) => (layout.value.sidebarWidth = size),
  () => sidebarPanel.value,
);
const rightResized = side(
  () => fitted.value.right,
  (size) => (layout.value.rightPanel.width = size),
  () => rightPanel.value,
);
// The window narrowed or widened: the side panels take the widths that fit, except while the user drags one.
watch(fitted, (next, before) => {
  if (byUser) return;
  if (next.sidebar > 0 && next.sidebar !== before.sidebar) sidebarPanel.value?.resize(next.sidebar);
  if (next.right > 0 && next.right !== before.right) rightPanel.value?.resize(next.right);
});
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col" data-testid="shell.workspace">
    <div ref="workspace" class="flex min-h-0 flex-1">
      <CommonResizablePanelGroup direction="horizontal" class="min-h-0 flex-1">
        <template v-if="layout.sidebarWidth > 0">
          <CommonResizablePanel
            id="shell-sidebar"
            ref="sidebarPanel"
            :order="1"
            size-unit="px"
            :default-size="layout.sidebarWidth"
            :min-size="SIDEBAR_MIN"
            :max-size="maxes.sidebar"
            @resize="sidebarResized"
          >
            <SidebarHost />
          </CommonResizablePanel>
          <!-- The centre's own border is the line; the handle only takes the drag. -->
          <CommonResizableHandle
            class="bg-transparent"
            data-testid="shell.sidebar.handle"
            @dragging="dragging"
            @keydown="keyed"
          />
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
          <CommonResizableHandle
            class="bg-transparent"
            data-testid="shell.panel.right.handle"
            @dragging="dragging"
            @keydown="keyed"
          />
          <CommonResizablePanel
            id="shell-right"
            ref="rightPanel"
            :order="3"
            size-unit="px"
            :default-size="layout.rightPanel.width"
            :min-size="RIGHT_MIN"
            :max-size="maxes.right"
            class="border-line-faint border-s"
            data-testid="shell.inset.right"
            @resize="rightResized"
          >
            <PanelHost location="right" />
          </CommonResizablePanel>
        </template>
      </CommonResizablePanelGroup>
    </div>
  </div>
</template>
