<script setup lang="ts">
import type { Site } from '@suite/contracts';
import { CommonBadge, CommonTabs, CommonTabsContent, CommonTabsList, CommonTabsTrigger } from '@suite/ui-kit';
import { computed, onBeforeUnmount, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { useSettingsStore } from '#app/shell/stores/settings';
import { useProject } from '../composables/project';
import { useRecipeStore } from '../stores/recipe';
import { useRequestStatsStore } from '../stores/request-stats';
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

// One site (local sites design §11.1; UI design pass, board OutSite v2): a branch site's branch line, then its header,
// then its tabs as a segmented control: the Overview (what runs, what it uses), Logs, Requests (capture and snapshot
// design §8.4), Settings, Recipe and Services, and a branch site's Snapshots (§16.5 item 3). The Logs tab follows its
// process, and the Services tab polls, only while on screen. The site's recipe is read when it is shown: Recipe edits
// it, and Settings edits the user's own commands it lists.
const props = defineProps<{ site: Site }>();
const { t } = useI18n();
const ui = useManagerUiStore();
const recipe = useRecipeStore();
const stats = useRequestStatsStore();
const project = useProject(() => props.site.projectId);
const settings = useSettingsStore();
// Phase 3 plan §3.6: simple mode shows one Start, the URL and one sentence; Details shows this view for the site.
const showAll = shallowRef(false);
watch(
  () => props.site.id,
  () => (showAll.value = false),
);
const simple = computed(() => settings.settings['sites.simpleMode'] && !showAll.value);
watch(
  () => props.site.id,
  (siteId) => {
    void recipe.load(siteId);
    void stats.load(siteId);
  },
  { immediate: true },
);
onBeforeUnmount(() => stats.hide());
/** The Requests tab's count: the requests recorded, "200+" past one page. */
const requestCount = computed(() => {
  if (stats.siteId !== props.site.id || stats.items.length === 0) return null;
  return stats.more ? `${stats.items.length}+` : String(stats.items.length);
});

/** The board's order: the Overview, then what you look at most. */
const ORDER: readonly SiteTab[] = [
  'overview',
  'logs',
  'requests',
  'services',
  'recipe',
  'settings',
  'snapshots',
];
const tabs = computed(() =>
  ORDER.filter((tab) => SITE_TABS.includes(tab) && (tab !== 'snapshots' || props.site.branch !== null)),
);
// A tab this site doesn't have (Snapshots, kept from a branch site) shows its Overview.
const tab = computed(() => (tabs.value.includes(ui.tab) ? ui.tab : 'overview'));

function onTab(value: string | number): void {
  if ((SITE_TABS as readonly unknown[]).includes(value)) ui.tab = value as SiteTab;
}
</script>

<template>
  <SimpleSiteView v-if="simple" :site="site" @details="showAll = true" />
  <div
    v-else
    class="bg-surface-1 dark:bg-background flex min-h-0 flex-1 flex-col"
    :data-testid="`sites.site.${site.id}`"
  >
    <BranchLine v-if="site.branch" :site="site" :branch="site.branch" />
    <div class="shrink-0 px-8 pt-7">
      <SiteHeader :site="site" :project="project" />
    </div>
    <CommonTabs :model-value="tab" class="flex min-h-0 flex-1 flex-col gap-0" @update:model-value="onTab">
      <!-- A narrow window scrolls the tabs sideways rather than cutting the last off (the hunt of 2026-11-18). The
           Requests count has full-strength text: on the track's soft fill, the neutral badge's second step fell under
           4.5:1 in Nord and Solarized dark (UI hunt 3, #15). -->
      <!-- From the start, not centred (the kit's default): centred, the overflow on the left can't be scrolled to. -->
      <CommonTabsList
        variant="segmented"
        class="mx-8 mt-5 max-w-[calc(100%-4rem)] justify-start overflow-x-auto"
      >
        <CommonTabsTrigger v-for="each in tabs" :key="each" :value="each" :data-testid="`sites.tabs.${each}`"
          >{{ t(`sites.tabs.${each}`)
          }}<CommonBadge
            v-if="each === 'requests' && requestCount !== null"
            tone="neutral"
            :dot="false"
            class="text-text ml-1.5 h-[18px] px-1.5"
            data-testid="sites.tabs.requests.count"
            >{{ requestCount }}</CommonBadge
          ></CommonTabsTrigger
        >
      </CommonTabsList>
      <CommonTabsContent value="overview" class="min-h-0 flex-1 overflow-auto px-8 pt-5 pb-10">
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
