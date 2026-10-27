<script setup lang="ts">
import type { Site } from '@suite/contracts';
import { CommonTabs, CommonTabsContent, CommonTabsList, CommonTabsTrigger } from '@suite/ui-kit';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { useSettingsStore } from '#app/shell/stores/settings';
import { useProject } from '../composables/project';
import { useRecipeStore } from '../stores/recipe';
import { SITE_TABS, useManagerUiStore, type SiteTab } from '../stores/ui';
import BranchLine from './BranchLine.vue';
import SimpleSiteView from './SimpleSiteView.vue';
import SiteHeader from './SiteHeader.vue';
import SiteLogs from './SiteLogs.vue';
import SiteOverview from './SiteOverview.vue';
import SiteRecipe from './SiteRecipe.vue';
import SiteRequests from './SiteRequests.vue';
import SiteServices from './SiteServices.vue';
import SiteSettings from './SiteSettings.vue';
import SiteSnapshots from './SiteSnapshots.vue';

// One site (local sites design §11.1): its header (and a branch site's branch line), then the Overview, Logs,
// Requests (capture and snapshot design §8.4), Settings, Recipe and Services tabs, and a branch site's Snapshots
// (§16.5 item 3). The Logs tab follows its process, and the Services tab polls, only while on screen. The site's recipe
// is read when it is shown: Recipe edits it, and Settings edits the user's own commands it lists.
const props = defineProps<{ site: Site }>();
const { t } = useI18n();
const ui = useManagerUiStore();
const recipe = useRecipeStore();
const project = useProject(() => props.site.projectId);
const settings = useSettingsStore();
// Phase 3 plan §3.6: simple mode shows one Start, the URL and one sentence; Details shows this view for the site.
const details = shallowRef(false);
watch(
  () => props.site.id,
  () => (details.value = false),
);
const simple = computed(() => settings.settings['sites.simpleMode'] && !details.value);
watch(
  () => props.site.id,
  (siteId) => void recipe.load(siteId),
  { immediate: true },
);

const tabs = computed(() => SITE_TABS.filter((tab) => tab !== 'snapshots' || props.site.branch !== null));
// A tab this site doesn't have (Snapshots, kept from a branch site) shows its Overview.
const tab = computed(() => (tabs.value.includes(ui.tab) ? ui.tab : 'overview'));

function onTab(value: string | number): void {
  if ((SITE_TABS as readonly unknown[]).includes(value)) ui.tab = value as SiteTab;
}
</script>

<template>
  <SimpleSiteView v-if="simple" :site="site" @details="details = true" />
  <div v-else class="flex min-h-0 flex-1 flex-col" :data-testid="`sites.site.${site.id}`">
    <SiteHeader :site="site" :project="project" />
    <BranchLine v-if="site.branch" :site="site" :branch="site.branch" />
    <CommonTabs :model-value="tab" class="flex min-h-0 flex-1 flex-col gap-0" @update:model-value="onTab">
      <CommonTabsList class="mx-4 mt-2 self-start">
        <CommonTabsTrigger
          v-for="each in tabs"
          :key="each"
          :value="each"
          :data-testid="`sites.tabs.${each}`"
          >{{ t(`sites.tabs.${each}`) }}</CommonTabsTrigger
        >
      </CommonTabsList>
      <CommonTabsContent value="overview" class="min-h-0 flex-1 overflow-auto">
        <SiteOverview :site="site" />
      </CommonTabsContent>
      <CommonTabsContent value="logs" class="flex min-h-0 flex-1 flex-col">
        <SiteLogs :site="site" />
      </CommonTabsContent>
      <CommonTabsContent value="requests" class="flex min-h-0 flex-1 flex-col">
        <SiteRequests :site="site" />
      </CommonTabsContent>
      <CommonTabsContent value="settings" class="min-h-0 flex-1 overflow-auto">
        <SiteSettings :site="site" :project="project" />
      </CommonTabsContent>
      <CommonTabsContent value="recipe" class="min-h-0 flex-1 overflow-auto">
        <SiteRecipe :site="site" />
      </CommonTabsContent>
      <CommonTabsContent value="services" class="min-h-0 flex-1 overflow-auto">
        <SiteServices :site="site" />
      </CommonTabsContent>
      <CommonTabsContent v-if="site.branch" value="snapshots" class="min-h-0 flex-1 overflow-auto">
        <SiteSnapshots :site="site" />
      </CommonTabsContent>
    </CommonTabs>
  </div>
</template>
