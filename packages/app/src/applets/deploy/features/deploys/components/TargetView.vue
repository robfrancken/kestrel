<script setup lang="ts">
import type { DeployTarget } from '@suite/contracts';
import { ArrowLeft } from '@lucide/vue';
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
import { liveDeployId } from '../composables/smoke-view';
import { projectFilePath, stepName } from '../composables/view';
import { useTargetsStore } from '../stores/targets';
import { isTargetTab, TARGET_TABS, useDeployUiStore } from '../stores/ui';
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

// One environment as a deploy target (deploy applet design §4.1 "Target tab", §4.2; UI design pass, board OrbEnv). Its
// page: the header (what is live, Deploy), then what stops it (one sentence and one action), or at most one notice
// (the recipe waits to be allowed, or the last deploy failed, with See what happened), Recent deploys (Activity), and a
// footer line naming the Server, the rung and "Releases, recipe, logs and checks". That link opens the details page,
// "← <environment>" and the tabs: Releases, Recipe, Checks, Environment (its .env keys and deploy key, deploy Phase 2
// plan §3.6), Smoke checks (deploy Phase 4 plan §3.1.2: against the live release), Logs (deploy Phase 4 plan §3.2) and
// CI (push-to-deploy, §3.6). Without a recipe, or without this environment's entry in it, the Recipe tab is where the
// fix happens, so it shows once the user asks for it.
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
/** The details page's tabs: every one but Activity, which is the environment's own page. */
const DETAIL_TABS = TARGET_TABS.filter((tab) => tab !== 'activity');
const details = computed(() => ui.tab !== 'activity');
const showTabs = computed(
  () =>
    details.value &&
    (problem.value === null ||
      problem.value === 'recipeNotApproved' ||
      (recipeFixable.value && ui.tab === 'recipe')),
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
const where = computed(() => {
  const server = props.target.server?.name ?? null;
  const path = props.target.settings?.path ?? null;
  if (server === null) return t('deploy.sidebar.noServer');
  return path === null ? server : t('deploy.sidebar.where', { server, path });
});

function onTab(value: string | number): void {
  if (isTargetTab(value)) ui.tab = value;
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
  <div class="flex min-h-0 flex-1 overflow-auto" :data-testid="`deploy.target.${target.environmentKey}`">
    <div
      class="mx-auto flex w-full flex-col gap-7 px-6 pt-10 pb-12 sm:px-10"
      :class="details ? 'max-w-[960px]' : 'max-w-[680px]'"
    >
      <TargetToolbar :target="target" :releases="releases.data.value" :subject="liveSubject">
        <template v-if="details" #breadcrumb>
          <CommonButton
            variant="link"
            size="xs"
            class="text-text-2 h-auto p-0 text-xs"
            data-testid="deploy.target.back"
            @click="ui.tab = 'activity'"
          >
            <ArrowLeft class="size-3.5" aria-hidden="true" />
            {{ t('deploy.page.back', { environment: envName }) }}
          </CommonButton>
        </template>
      </TargetToolbar>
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
      <template v-else-if="showTabs">
        <RecipeApproval v-if="problem === 'recipeNotApproved'" :target="target" />
        <CommonTabs
          :model-value="ui.tab"
          class="flex min-h-0 flex-1 flex-col gap-3"
          @update:model-value="onTab"
        >
          <CommonTabsList class="self-start">
            <CommonTabsTrigger
              v-for="tab in DETAIL_TABS"
              :key="tab"
              :value="tab"
              :data-testid="`deploy.tabs.${tab}`"
              >{{ t(`deploy.tabs.${tab}`) }}</CommonTabsTrigger
            >
          </CommonTabsList>
          <CommonTabsContent value="releases">
            <ReleasesTab :target="target" :releases="releases" />
          </CommonTabsContent>
          <CommonTabsContent value="recipe">
            <RecipeTab />
          </CommonTabsContent>
          <CommonTabsContent value="checks">
            <ChecksTab :target="target" />
          </CommonTabsContent>
          <CommonTabsContent value="environment">
            <EnvironmentTab :target="target" />
          </CommonTabsContent>
          <CommonTabsContent value="smoke">
            <SmokeChecks
              history
              :environment-key="target.environmentKey"
              :deploy-id="liveDeployId(releases.data.value)"
            />
          </CommonTabsContent>
          <CommonTabsContent value="logs" class="flex min-h-[28rem] flex-col">
            <LogsTab :target="target" :releases="releases" />
          </CommonTabsContent>
          <CommonTabsContent value="ci">
            <CiTab :target="target" />
          </CommonTabsContent>
        </CommonTabs>
      </template>
      <template v-else>
        <RecipeApproval v-if="problem === 'recipeNotApproved'" :target="target" />
        <CommonNotice v-else-if="failed" tone="failed" data-testid="deploy.target.failed">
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
        <ActivityTab :target="target" />
        <p
          class="text-text-3 flex flex-wrap items-center text-xs [&>*+*]:before:mx-1.5 [&>*+*]:before:content-['·']"
          data-testid="deploy.target.footer"
        >
          <span data-testid="deploy.toolbar.where">{{ where }}</span>
          <span data-testid="deploy.toolbar.rung">{{
            t('deploy.toolbar.rung', { rung: t(`deploy.rung.${target.rung.rung}`) })
          }}</span>
          <CommonButton
            variant="link"
            size="xs"
            class="text-text-2 h-auto p-0 text-xs underline"
            data-testid="deploy.target.details"
            @click="ui.tab = 'releases'"
            >{{ t('deploy.page.details') }}</CommonButton
          >
        </p>
      </template>
    </div>
  </div>
</template>
