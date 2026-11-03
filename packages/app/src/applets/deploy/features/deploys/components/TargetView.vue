<script setup lang="ts">
import type { DeployTarget } from '@suite/contracts';
import { CommonTabs, CommonTabsContent, CommonTabsList, CommonTabsTrigger } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';
import { useReleases } from '../composables/releases';
import { liveDeployId } from '../composables/smoke-view';
import { projectFilePath } from '../composables/view';
import { useTargetsStore } from '../stores/targets';
import { TARGET_TABS, useDeployUiStore, type TargetTab } from '../stores/ui';
import ActivityTab from './ActivityTab.vue';
import ChecksTab from './ChecksTab.vue';
import CiTab from './CiTab.vue';
import DeployEmpty from './DeployEmpty.vue';
import EnvironmentTab from './EnvironmentTab.vue';
import LogsTab from './LogsTab.vue';
import RecipeApproval from './RecipeApproval.vue';
import RecipeTab from './RecipeTab.vue';
import ReleasesTab from './ReleasesTab.vue';
import SmokeChecks from './SmokeChecks.vue';
import TargetToolbar from './TargetToolbar.vue';

// One environment as a deploy target (deploy applet design §4.1 "Target tab", §4.2): its toolbar, then what stops it
// (one sentence and one action) or its Activity, Releases, Recipe, Checks, Environment (its .env keys and deploy key,
// deploy Phase 2 plan §3.6), Smoke checks (deploy Phase 4 plan §3.1.2: against the live release), Logs (deploy
// Phase 4 plan §3.2) and CI (push-to-deploy, §3.6). Without a recipe, or without this environment's entry in it, the
// Recipe tab is where the fix happens, so it shows once the user asks for it.
const props = defineProps<{ target: DeployTarget }>();
const { t } = useI18n();
const ctx = useShell();
const store = useTargetsStore();
const ui = useDeployUiStore();
const releases = useReleases(
  () => store.projectId,
  () => props.target,
);

const environment = computed(() => store.environment(props.target.environmentKey));
const envName = computed(() => environment.value?.name ?? props.target.environmentKey);
const problem = computed(() => props.target.problem);
const recipeFixable = computed(() => problem.value === 'noRecipe' || problem.value === 'noSettings');
const showTabs = computed(
  () =>
    problem.value === null ||
    problem.value === 'recipeNotApproved' ||
    (recipeFixable.value && ui.tab === 'recipe'),
);

function onTab(value: string | number): void {
  if ((TARGET_TABS as readonly unknown[]).includes(value)) ui.tab = value as TargetTab;
}

async function createRecipe(): Promise<void> {
  if (problem.value === 'noRecipe') {
    const suggested = await store.suggest();
    if (!suggested) return;
    ui.draft = suggested;
  }
  ui.tab = 'recipe';
}

const showOverview = (): void =>
  void ctx.commands
    .execute('projects.showOverview', {
      projectId: store.projectId,
      environmentKey: props.target.environmentKey,
    })
    .catch(() => undefined);

function openInEditor(): void {
  const project = store.project;
  if (project === null) return;
  void ctx.commands
    .execute('shell.openInEditor', {
      projectId: project.id,
      payload: { path: projectFilePath(project.rootPath) },
    })
    .catch(() => undefined);
}

const invalidText = computed(() => {
  const error = store.recipe?.error;
  return t('deploy.empty.invalidRecipe', { path: error?.path ?? '', message: error?.message ?? '' });
});
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col" :data-testid="`deploy.target.${target.environmentKey}`">
    <TargetToolbar :target="target" :releases="releases.data.value" />
    <DeployEmpty
      v-if="problem === 'folderMissing'"
      state="folderMissing"
      :title="t('deploy.empty.folderMissing', { project: store.project?.name ?? '' })"
    />
    <DeployEmpty
      v-else-if="problem === 'invalidRecipe'"
      state="invalidRecipe"
      :title="invalidText"
      :action="t('deploy.empty.openInEditor')"
      :disabled="!ctx.commands.exists('shell.openInEditor')"
      :reason="t('deploy.off.noEditor')"
      @action="openInEditor"
    />
    <DeployEmpty
      v-else-if="problem === 'noServer'"
      state="noServer"
      :title="t('deploy.empty.noServer', { environment: envName })"
      :action="t('deploy.empty.linkServer')"
      @action="showOverview"
    />
    <DeployEmpty
      v-else-if="problem === 'severalServers' || problem === 'serverMissing' || problem === 'serverNotListed'"
      :state="problem"
      :title="t(`deploy.empty.${problem}`, { environment: envName })"
      :action="t('deploy.empty.showOverview')"
      @action="showOverview"
    />
    <DeployEmpty
      v-else-if="problem === 'noRecipe' && !showTabs"
      state="noRecipe"
      :title="t('deploy.empty.noRecipe', { project: store.project?.name ?? '' })"
      :action="t('deploy.empty.createRecipe')"
      @action="createRecipe"
    />
    <DeployEmpty
      v-else-if="problem === 'noSettings' && !showTabs"
      state="noSettings"
      :title="t('deploy.empty.noSettings', { environment: envName })"
      :action="t('deploy.empty.addSettings', { environment: envName })"
      @action="createRecipe"
    />
    <template v-else>
      <RecipeApproval v-if="problem === 'recipeNotApproved'" :target="target" />
      <CommonTabs
        :model-value="ui.tab"
        class="flex min-h-0 flex-1 flex-col gap-0"
        @update:model-value="onTab"
      >
        <CommonTabsList class="mx-4 mt-2 self-start">
          <CommonTabsTrigger
            v-for="tab in TARGET_TABS"
            :key="tab"
            :value="tab"
            :data-testid="`deploy.tabs.${tab}`"
            >{{ t(`deploy.tabs.${tab}`) }}</CommonTabsTrigger
          >
        </CommonTabsList>
        <CommonTabsContent value="activity" class="min-h-0 flex-1 overflow-auto">
          <ActivityTab :target="target" />
        </CommonTabsContent>
        <CommonTabsContent value="releases" class="min-h-0 flex-1 overflow-auto">
          <ReleasesTab :target="target" :releases="releases" />
        </CommonTabsContent>
        <CommonTabsContent value="recipe" class="min-h-0 flex-1 overflow-auto">
          <RecipeTab />
        </CommonTabsContent>
        <CommonTabsContent value="checks" class="min-h-0 flex-1 overflow-auto">
          <ChecksTab :target="target" />
        </CommonTabsContent>
        <CommonTabsContent value="environment" class="min-h-0 flex-1 overflow-auto">
          <EnvironmentTab :target="target" />
        </CommonTabsContent>
        <CommonTabsContent value="smoke" class="min-h-0 flex-1 overflow-auto px-4 py-3">
          <SmokeChecks
            history
            :environment-key="target.environmentKey"
            :deploy-id="liveDeployId(releases.data.value)"
          />
        </CommonTabsContent>
        <CommonTabsContent value="logs" class="flex min-h-0 flex-1 flex-col">
          <LogsTab :target="target" :releases="releases" />
        </CommonTabsContent>
        <CommonTabsContent value="ci" class="min-h-0 flex-1 overflow-auto">
          <CiTab :target="target" />
        </CommonTabsContent>
      </CommonTabs>
    </template>
  </div>
</template>
