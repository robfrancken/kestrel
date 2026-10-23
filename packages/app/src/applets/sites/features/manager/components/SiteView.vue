<script setup lang="ts">
import type { Site } from '@suite/contracts';
import { CommonTabs, CommonTabsContent, CommonTabsList, CommonTabsTrigger } from '@suite/ui-kit';
import { useI18n } from 'vue-i18n';

import { useProject } from '../composables/project';
import { SITE_TABS, useManagerUiStore, type SiteTab } from '../stores/ui';
import BranchLine from './BranchLine.vue';
import SiteHeader from './SiteHeader.vue';
import SiteLogs from './SiteLogs.vue';
import SiteOverview from './SiteOverview.vue';
import SiteServices from './SiteServices.vue';
import SiteSettings from './SiteSettings.vue';

// One site (local sites design §11.1): its header (and a branch site's branch line), then the Overview, Logs,
// Services and Settings tabs. The Logs tab follows its process, and the Services tab polls, only while on screen.
const props = defineProps<{ site: Site }>();
const { t } = useI18n();
const ui = useManagerUiStore();
const project = useProject(() => props.site.projectId);

function onTab(value: string | number): void {
  if ((SITE_TABS as readonly unknown[]).includes(value)) ui.tab = value as SiteTab;
}
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col" :data-testid="`sites.site.${site.id}`">
    <SiteHeader :site="site" :project="project" />
    <BranchLine v-if="site.branch" :site="site" :branch="site.branch" />
    <CommonTabs :model-value="ui.tab" class="flex min-h-0 flex-1 flex-col gap-0" @update:model-value="onTab">
      <CommonTabsList class="mx-4 mt-2 self-start">
        <CommonTabsTrigger
          v-for="tab in SITE_TABS"
          :key="tab"
          :value="tab"
          :data-testid="`sites.tabs.${tab}`"
          >{{ t(`sites.tabs.${tab}`) }}</CommonTabsTrigger
        >
      </CommonTabsList>
      <CommonTabsContent value="overview" class="min-h-0 flex-1 overflow-auto">
        <SiteOverview :site="site" />
      </CommonTabsContent>
      <CommonTabsContent value="logs" class="flex min-h-0 flex-1 flex-col">
        <SiteLogs :site="site" />
      </CommonTabsContent>
      <CommonTabsContent value="services" class="min-h-0 flex-1 overflow-auto">
        <SiteServices :site="site" />
      </CommonTabsContent>
      <CommonTabsContent value="settings" class="min-h-0 flex-1 overflow-auto">
        <SiteSettings :site="site" :project="project" />
      </CommonTabsContent>
    </CommonTabs>
  </div>
</template>
