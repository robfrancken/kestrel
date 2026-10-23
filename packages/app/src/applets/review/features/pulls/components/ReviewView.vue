<script setup lang="ts">
import { CommonResizableHandle, CommonResizablePanel, CommonResizablePanelGroup } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { useWorkspaceStore } from '#app/shell/stores/workspace';
import ChooseRepositoryDialog from './ChooseRepositoryDialog.vue';
import FinishDialog from './FinishDialog.vue';
import PullSidebar from './PullSidebar.vue';
import SessionPanel from './SessionPanel.vue';
import WithdrawDialog from './WithdrawDialog.vue';

// The applet's whole view (review design §4.1): the shell renders a later applet only through its welcome view, so it
// lays out its own sidebar of pull requests (sized and toggled like the shell's, in the applet's saved layout) beside
// the session panel.
const { t } = useI18n();
const workspace = useWorkspaceStore();
const layout = computed(() => workspace.layout);

function onResize(size: number): void {
  // Splitters report 0 while hidden or before layout (and always in DOM-less tests): keep the saved size.
  if (size > 0) layout.value.sidebarWidth = Math.round(size);
}
</script>

<template>
  <div class="flex min-h-0 flex-1" data-testid="review.view">
    <h1 class="sr-only">{{ t('review.fullTitle') }}</h1>
    <CommonResizablePanelGroup direction="horizontal" class="min-h-0 flex-1">
      <template v-if="layout.sidebarWidth > 0">
        <CommonResizablePanel
          id="review-sidebar"
          :order="1"
          size-unit="px"
          :default-size="layout.sidebarWidth"
          :min-size="220"
          :max-size="520"
          class="border-line border-r"
          @resize="onResize"
        >
          <PullSidebar />
        </CommonResizablePanel>
        <CommonResizableHandle class="bg-transparent" data-testid="review.sidebar.handle" />
      </template>
      <CommonResizablePanel id="review-main" :order="2">
        <SessionPanel />
      </CommonResizablePanel>
    </CommonResizablePanelGroup>
    <ChooseRepositoryDialog />
    <FinishDialog />
    <WithdrawDialog />
  </div>
</template>
