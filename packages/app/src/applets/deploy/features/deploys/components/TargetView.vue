<script setup lang="ts">
import type { DeployTarget } from '@suite/contracts';
import {
  CommonButton,
  CommonNotice,
  CommonTabs,
  CommonTabsContent,
  CommonTabsList,
  CommonTabsTrigger,
} from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';
import { liveRelease, useReleases } from '../composables/releases';
import { projectFilePath, stepName, targetWhere } from '../composables/view';
import { useTargetsStore } from '../stores/targets';
import { PAGE_TABS, targetTabOf, useDeployUiStore } from '../stores/ui';
import ActivityTab from './ActivityTab.vue';
import ChecksTab from './ChecksTab.vue';
import ChecksCard from './ChecksCard.vue';
import CiTab from './CiTab.vue';
import DeployEmpty from './DeployEmpty.vue';
import EnvPage from './EnvPage.vue';
import LiveNowCard from './LiveNowCard.vue';
import LogsTab from './LogsTab.vue';
import PendingCommits from './PendingCommits.vue';
import RecipeApproval from './RecipeApproval.vue';
import RecipeTab from './RecipeTab.vue';
import ReleasesTab from './ReleasesTab.vue';
import TargetToolbar from './TargetToolbar.vue';

// One environment as a deploy target (deploy applet design §4.1 "Target tab", §4.2; UI design pass v2, board OrbEnv,
// and boards OrbReleases, OrbRecipe, OrbChecks, OrbLogs, OrbCI). Its page: the header (Deploy), then what stops it
// (one sentence and one action), or the segmented tabs. Overview holds at most one notice (the recipe waits to be
// allowed, or the last deploy failed, with See what happened), the Live now and Checks cards, Waiting to go out
// (deploy.pending) and Recent deploys as list cards, and a facts line naming the Server and the rung; then Releases,
// Recipe, Checks (with the smoke checks against the live release, deploy Phase 4 plan §3.1.2), Logs (§3.2) and Push to
// deploy (§3.6). The `.env` page (deploy Phase 2 plan §3.6) opens
// from the header's ··· menu, with "← <environment>" back. Without a recipe, or without this environment's entry in
// it, the Recipe tab is where the fix happens, so it shows once the user asks for it.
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

/** The last run, when it failed: the page's notice says so, with See what happened. */
const failed = computed(() => (props.target.lastRun?.state === 'failed' ? props.target.lastRun : null));
const failedText = computed(() => {
  const run = failed.value;
  if (!run) return '';
  if (run.revertedTo) return t('deploy.page.failedAfterSwitch', { release: run.revertedTo });
  if (!run.failedStep) return t('deploy.page.failedNoStep');
  const name = stepName(run.failedStep);
  return t('deploy.page.failed', { step: t(`deploy.step.${name.key}`, { n: name.n ?? 0 }) });
});
/** The live release's commit subject, when the last run here put it live. */
const liveSubject = computed(() => {
  const last = props.target.lastRun;
  const live = liveRelease(releases.data.value);
  return last && live && last.releaseId === live.releaseId ? last.commitSubject : null;
});
const where = computed(() => targetWhere(props.target, t));

function onTab(value: string | number): void {
  const tab = targetTabOf(value);
  if (tab !== null) ui.tab = tab;
}

async function createRecipe(): Promise<void> {
  if (problem.value === 'noRecipe') {
    const suggested = await store.suggest();
    if (!suggested) return;
    ui.draft = suggested;
  }
  ui.editingRecipe = true;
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
  <div class="flex min-h-0 flex-1 overflow-auto" :data-testid="`deploy.target.${target.environmentKey}`">
    <EnvPage v-if="ui.tab === 'environment' && showTabs" :target="target" />
    <div v-else class="page-panel flex flex-col gap-7 pt-10 pb-12">
      <TargetToolbar :target="target" :explained="!showTabs" />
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
        :reason="ctx.commands.exists('shell.openInEditor') ? null : t('deploy.off.noEditor')"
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
        v-else-if="
          problem === 'severalServers' || problem === 'serverMissing' || problem === 'serverNotListed'
        "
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
      <CommonTabs
        v-else
        :model-value="ui.tab"
        class="flex min-h-0 flex-1 flex-col gap-6"
        @update:model-value="onTab"
      >
        <!-- A narrow window scrolls the tabs sideways rather than cutting the last off (the hunt of 2026-11-18). A
             scroll box gives up its height to a tall tab beneath it, so it keeps its own (UI polish 2026-12-24). -->
        <CommonTabsList variant="segmented" class="max-w-full shrink-0 self-stretch overflow-x-auto">
          <CommonTabsTrigger
            v-for="tab in PAGE_TABS"
            :key="tab"
            :value="tab"
            :data-testid="`deploy.tabs.${tab}`"
            >{{ t(`deploy.tabs.${tab}`) }}</CommonTabsTrigger
          >
        </CommonTabsList>
        <RecipeApproval v-if="problem === 'recipeNotApproved'" :target="target" />
        <CommonTabsContent value="activity" class="flex flex-col gap-4">
          <CommonNotice
            v-if="failed && problem !== 'recipeNotApproved'"
            tone="failed"
            data-testid="deploy.target.failed"
          >
            {{ failedText }}
            <template #action>
              <CommonButton
                variant="outline"
                size="sm"
                data-testid="deploy.target.failed.open"
                @click="ui.openRun(failed.deployId, failed.environmentKey)"
                >{{ t('deploy.page.seeWhat') }}</CommonButton
              >
            </template>
          </CommonNotice>
          <div class="grid gap-4 sm:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
            <LiveNowCard :releases="releases.data.value" :subject="liveSubject" />
            <ChecksCard :target="target" />
          </div>
          <!-- The two list cards end level (board OrbEnv), whichever is longer. -->
          <div class="grid gap-4 sm:grid-cols-2">
            <PendingCommits :target="target" />
            <ActivityTab
              :target="target"
              :live-release-id="liveRelease(releases.data.value)?.releaseId ?? null"
            />
          </div>
          <p
            class="text-text-3 flex flex-wrap items-center text-xs [&>*+*]:before:mx-1.5 [&>*+*]:before:content-['·']"
            data-testid="deploy.target.footer"
          >
            <span data-testid="deploy.toolbar.where">{{ where }}</span>
            <span data-testid="deploy.toolbar.rung">{{
              t('deploy.toolbar.rung', { rung: t(`deploy.rung.${target.rung.rung}`) })
            }}</span>
          </p>
        </CommonTabsContent>
        <CommonTabsContent value="releases">
          <ReleasesTab :target="target" :releases="releases" />
        </CommonTabsContent>
        <CommonTabsContent value="recipe">
          <RecipeTab />
        </CommonTabsContent>
        <CommonTabsContent value="checks">
          <ChecksTab :target="target" :releases="releases.data.value" />
        </CommonTabsContent>
        <CommonTabsContent value="logs" class="flex min-h-[28rem] flex-col">
          <LogsTab :target="target" :releases="releases" />
        </CommonTabsContent>
        <CommonTabsContent value="ci">
          <CiTab :target="target" />
        </CommonTabsContent>
      </CommonTabs>
    </div>
  </div>
</template>
