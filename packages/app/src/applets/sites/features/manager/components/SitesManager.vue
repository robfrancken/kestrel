<script setup lang="ts">
import { CommonResizableHandle, CommonResizablePanel, CommonResizablePanelGroup } from '@suite/ui-kit';
import { computed, onMounted } from 'vue';
import { useI18n } from 'vue-i18n';

import EmptyState from '#app/shared/components/EmptyState.vue';
import { useWorkspaceStore } from '#app/shell/stores/workspace';
import { useSitesStore } from '../stores/sites';
import { useSystemStore } from '../stores/system';
import { useManagerUiStore } from '../stores/ui';
import AddSiteDialog from './AddSiteDialog.vue';
import RuntimeInstallConfirm from './RuntimeInstallConfirm.vue';
import RuntimesPanel from './RuntimesPanel.vue';
import BranchDialog from './BranchDialog.vue';
import BucketDropDialog from './BucketDropDialog.vue';
import ImageDialog from './ImageDialog.vue';
import NativeRemoveDialog from './NativeRemoveDialog.vue';
import ParityView from './ParityView.vue';
import ShareDialog from './ShareDialog.vue';
import NativeServicesPanel from './NativeServicesPanel.vue';
import SitesEmpty from './SitesEmpty.vue';
import SitesList from './SitesList.vue';
import SitesSidebar from './SitesSidebar.vue';
import SiteView from './SiteView.vue';
import SystemPanel from './SystemPanel.vue';
import SystemPreviewDialog from './SystemPreviewDialog.vue';

// The sites applet's whole view (local sites design §11.1): the shell renders a later applet only through its welcome
// view, so the manager lays out its own sidebar (sized and toggled like the shell's, ⌘B, in the applet's saved layout),
// the shown site, the list of sites under No project (board OutSites v2), or the empty state, the Add site dialog and the Run branch dialog; the runtimes, native services and
// System integration panels. The system changes are read once it shows: a site's header says when the hosts file
// lacks its name.
const { t } = useI18n();
const workspace = useWorkspaceStore();
const store = useSitesStore();
const ui = useManagerUiStore();
const layout = computed(() => workspace.layout);
const system = useSystemStore();
onMounted(() => void system.load());

function onResize(size: number): void {
  // Splitters report 0 while hidden or before layout (and always in DOM-less tests): keep the saved size.
  if (size > 0) layout.value.sidebarWidth = Math.round(size);
}
</script>

<template>
  <div class="flex min-h-0 flex-1" data-testid="sites.manager">
    <h1 class="sr-only">{{ t('sites.fullTitle') }}</h1>
    <CommonResizablePanelGroup direction="horizontal" class="min-h-0 flex-1">
      <template v-if="layout.sidebarWidth > 0">
        <CommonResizablePanel
          id="sites-sidebar"
          :order="1"
          size-unit="px"
          :default-size="layout.sidebarWidth"
          :min-size="180"
          :max-size="480"
          class="border-line border-r"
          @resize="onResize"
        >
          <SitesSidebar />
        </CommonResizablePanel>
        <CommonResizableHandle class="bg-transparent" data-testid="sites.sidebar.handle" />
      </template>
      <CommonResizablePanel id="sites-main" :order="2">
        <div class="flex h-full min-h-0 flex-col">
          <SiteView v-if="ui.shown" :key="ui.shown.id" :site="ui.shown" />
          <EmptyState
            v-else-if="store.loadError"
            :title="t('sites.empty.loadFailed')"
            :error="store.loadError"
            :retry="store.refresh"
            data-testid="sites.empty.loadFailed"
          />
          <SitesList v-else-if="store.loaded && store.projectId === null && store.shown.length > 0" />
          <SitesEmpty v-else-if="store.loaded" />
        </div>
      </CommonResizablePanel>
    </CommonResizablePanelGroup>
    <AddSiteDialog />
    <BranchDialog />
    <ImageDialog />
    <RuntimesPanel />
    <NativeServicesPanel />
    <NativeRemoveDialog />
    <BucketDropDialog />
    <ShareDialog />
    <ParityView />
    <RuntimeInstallConfirm />
    <SystemPanel />
    <SystemPreviewDialog />
  </div>
</template>
