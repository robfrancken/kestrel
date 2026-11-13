<script setup lang="ts">
import { ArrowLeft, FileText, RotateCcw, RotateCw, Rocket, Server as ServerIcon, X } from '@lucide/vue';
import {
  CommonBadge,
  CommonButton,
  CommonCard,
  CommonChip,
  CommonIconTile,
  CommonPageHeader,
  CommonProgress,
  CommonSpinner,
} from '@suite/ui-kit';
import { computed, onBeforeUnmount, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import ShortcutHint from '#app/shared/components/ShortcutHint.vue';
import { formatDuration, isFinal, runTone, shortSha, stepLabel, stepName } from '../composables/view';
import { useShell } from '#app/shell/use-shell';
import { useRunStore } from '../stores/run';
import { useTargetsStore } from '../stores/targets';
import { useDeployUiStore } from '../stores/ui';
import FailedTail from './FailedTail.vue';
import InvestigatePanel from './InvestigatePanel.vue';
import PlanPanel from './PlanPanel.vue';
import RunServers from './RunServers.vue';
import RunLog from './RunLog.vue';
import SmokeChecks from './SmokeChecks.vue';
import StepList from './StepList.vue';

// A run (deploy applet design §4.1 "Run tab"; UI design pass v2, boards OrbDeployRun and OrbDeployFail): the deploy
// tile, what it does ("Deploying develop to Staging"), its state as a badge, branch@sha as a chip, the elapsed time and
// Cancel (⌘.) while it runs; a progress bar; the steps as a card beside the Server's card (its current step) and the
// log. A failed run is a red card naming its step, exit code and last lines, and whether anything went live, with Logs
// and Deploy again (the Deploy sheet, which never starts by itself); a detached one offers Reconnect. Only step changes are announced. A run on several
// Servers shows each Server's leg, and one that failed after some Servers switched offers Roll back all (deploy Phase 2
// plan §3.7), which undoes the whole deploy on every Server as one run with one approval. A failed run's tail links its
// stack frames into the editor, and its Investigate row offers the hand-offs of workflow 9 (Phase 2 plan §3.8). A run
// that succeeded shows the recipe's smoke checks, with Run (deploy Phase 4 plan §3.1.2), when the recipe lists some or
// deploy.runSmokeChecks opened it. UI design pass (board OrbPlan): while the run waits for approval, its plan is the
// whole page (PlanPanel), with the steps so far and the log folded into it.
const { t } = useI18n();
const ctx = useShell();
const store = useRunStore();
const targets = useTargetsStore();
const ui = useDeployUiStore();

const now = shallowRef(Date.now());
const timer = setInterval(() => (now.value = Date.now()), 1000);
onBeforeUnmount(() => clearInterval(timer));

const run = computed(() => store.run);
const ownProject = computed(() => run.value !== null && run.value.projectId === targets.projectId);
const environment = computed(() =>
  ownProject.value ? targets.environment(run.value?.environmentKey ?? null) : null,
);
const envName = computed(() => environment.value?.name ?? run.value?.environmentKey ?? '');
const final = computed(() => run.value !== null && isFinal(run.value.state));
const elapsed = computed(() => {
  const shown = run.value;
  if (!shown) return '';
  const end = shown.finishedAt === null ? now.value : Date.parse(shown.finishedAt);
  const d = formatDuration(end - Date.parse(shown.startedAt));
  return d === null ? '' : t('deploy.duration', d);
});
const waitingPlan = computed(() => {
  const shown = run.value;
  return shown && shown.state === 'awaitingApproval' && shown.plan ? { ...shown, plan: shown.plan } : null;
});
const failedStep = computed(() => {
  const shown = run.value;
  if (!shown?.failedStep) return null;
  const name = stepName(shown.failedStep);
  const step = shown.steps.find((s) => s.id === shown.failedStep);
  return {
    name: t(`deploy.step.${name.key}`, { n: name.n ?? 0 }),
    exitCode: step?.exitCode ?? null,
  };
});
/** The Servers still live on the failed run's release: what Roll back all puts back. */
const partialLive = computed(() => {
  const shown = run.value;
  if (!shown?.partial || !ownProject.value) return null;
  return shown.servers.filter((leg) => leg.live).map((leg) => leg.serverName);
});

async function rollbackAll(): Promise<void> {
  const shown = run.value;
  if (!shown) return;
  const deployId = await targets.rollback(shown.environmentKey, { undoDeployId: shown.deployId });
  if (deployId !== undefined) ui.openRun(deployId, shown.environmentKey);
}

const showsSmoke = computed(() => {
  const shown = run.value;
  if (!shown || !ownProject.value || shown.state !== 'succeeded') return false;
  return (targets.recipe?.section?.recipe.smoke?.checks.length ?? 0) > 0 || ui.smokeAsked === shown.deployId;
});

/** The page's title: what the run does, in the present while it runs. */
const title = computed(() => {
  const shown = run.value;
  if (!shown) return '';
  const params = {
    ref: shown.branch ?? shown.ref ?? '',
    environment: envName.value,
    release: shown.releaseId ?? '',
  };
  if (shown.kind === 'rollback')
    return t(final.value ? 'deploy.run.titleRollback' : 'deploy.run.titleRollingBack', params);
  return t(final.value ? 'deploy.run.title' : 'deploy.run.titleRunning', params);
});
/** How far the run is: the steps done or skipped of all of them. */
const progress = computed(() => {
  const steps = run.value?.steps ?? [];
  if (steps.length === 0) return 0;
  const done = steps.filter((step) => step.state === 'ok' || step.state === 'skipped').length;
  return Math.round((done / steps.length) * 100);
});
/** The step running now, for the server's card. */
const current = computed(() => run.value?.steps.find((step) => step.state === 'running') ?? null);
const showLog = shallowRef(false);
const deployAgain = (): void =>
  void ctx.commands
    .execute('deploy.deploy', { environmentKey: run.value?.environmentKey, payload: {} })
    .catch(() => undefined);

const revision = computed(() => {
  const shown = run.value;
  if (!shown) return '';
  const sha = shortSha(shown.sha);
  const ref = shown.branch ?? shown.ref ?? '';
  return sha === '' ? ref : t('deploy.run.revision', { ref, sha });
});
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col" data-testid="deploy.run" :data-deploy-id="run?.deployId">
    <p class="sr-only" aria-live="polite" data-testid="deploy.run.announce">{{ store.announcement }}</p>
    <div v-if="waitingPlan" class="flex min-h-0 flex-1 overflow-auto">
      <PlanPanel
        :run="waitingPlan"
        :environment="envName"
        :now="now"
        :stale="store.stalePlan"
        :busy="store.busy"
        @approve="store.approve($event)"
        @discard="store.cancel()"
        @refresh="store.refreshPlan()"
      />
    </div>
    <div v-else class="min-h-0 flex-1 overflow-auto">
      <div class="mx-auto grid w-full max-w-[1000px] gap-4 px-6 pt-8 pb-12 sm:px-10">
        <CommonPageHeader :title="title" :menu-label="title">
          <template #lead>
            <CommonIconTile applet="deploy" :size="44"><Rocket aria-hidden="true" /></CommonIconTile>
          </template>
          <template #breadcrumb>
            <CommonButton
              variant="link"
              size="xs"
              class="text-text-2 h-auto gap-1 p-0 text-xs"
              :aria-label="t('deploy.run.back', { environment: envName })"
              data-testid="deploy.run.back"
              @click="ui.closeRun()"
            >
              <ArrowLeft class="size-3.5" aria-hidden="true" />
              <!-- The Project's own name for the environment: data. -->
              <span translate="no">{{ envName }}</span>
            </CommonButton>
          </template>
          <template #title>
            <span data-testid="deploy.run.kind">{{ title }}</span>
          </template>
          <template v-if="run" #status>
            <div class="mt-0.5 flex flex-wrap items-center gap-1.5">
              <CommonBadge :tone="runTone(run.state)" data-testid="deploy.run.state">{{
                t(`deploy.state.${run.state}`)
              }}</CommonBadge>
              <CommonChip v-if="revision" mono data-testid="deploy.run.revision">{{ revision }}</CommonChip>
              <CommonSpinner
                v-if="run.state === 'preparing' || run.state === 'running'"
                class="text-text-3 size-3.5"
                aria-hidden="true"
              />
              <span class="text-text-3 text-xs tabular-nums" data-testid="deploy.run.elapsed">{{
                elapsed
              }}</span>
            </div>
          </template>
          <template v-if="run" #actions>
            <template v-if="!final">
              <CommonButton variant="outline" data-testid="deploy.run.cancel" @click="store.cancel()">
                <X class="size-3.5" aria-hidden="true" />
                {{ t(run.state === 'awaitingApproval' ? 'deploy.plan.discard' : 'deploy.run.cancel') }}
                <ShortcutHint
                  :command-id="run.state === 'awaitingApproval' ? 'deploy.discardPlan' : 'deploy.cancel'"
                />
              </CommonButton>
            </template>
            <template v-else-if="run.state === 'failed'">
              <CommonButton
                variant="outline"
                :aria-expanded="showLog"
                data-testid="deploy.run.showLog"
                @click="showLog = !showLog"
              >
                <FileText class="size-3.5" aria-hidden="true" />
                {{ t('deploy.run.logs') }}
              </CommonButton>
              <CommonButton v-if="ownProject" data-testid="deploy.run.again" @click="deployAgain">
                <RotateCw class="size-3.5" aria-hidden="true" />
                {{ t('deploy.run.again') }}
              </CommonButton>
            </template>
          </template>
        </CommonPageHeader>

        <template v-if="run">
          <CommonProgress
            v-if="!final"
            :model-value="progress"
            class="h-1.5"
            :aria-label="t('deploy.run.progress', { n: progress })"
            data-testid="deploy.run.progress"
          />
          <div
            v-if="run.state === 'detached'"
            class="bg-warning-soft flex items-center gap-2 rounded-[var(--suite-radius-card)] px-3 py-2 text-sm"
            role="status"
            data-testid="deploy.empty.detached"
          >
            <span class="flex-1">{{ t('deploy.empty.detached', { server: run.serverName }) }}</span>
            <CommonButton size="sm" data-testid="deploy.empty.detached.action" @click="store.retry()">
              <RotateCw class="size-3.5" aria-hidden="true" />
              {{ t('deploy.run.retry') }}
            </CommonButton>
          </div>
          <CommonCard
            v-if="run.state === 'failed'"
            class="ring-danger/30 gap-3 px-4 py-4 ring-1"
            role="alert"
            data-testid="deploy.run.failure"
          >
            <div class="flex items-start gap-3">
              <CommonIconTile :size="44" tone="danger"><X aria-hidden="true" /></CommonIconTile>
              <div class="grid min-w-0 flex-1 gap-1.5">
                <p class="text-text font-semibold">
                  {{
                    failedStep
                      ? t('deploy.run.failedTitle', { step: failedStep.name })
                      : (run.error?.message ?? t('deploy.state.failed'))
                  }}
                </p>
                <div class="flex flex-wrap items-center gap-1.5">
                  <CommonChip v-if="failedStep">{{
                    t('deploy.run.exitCode', { code: failedStep.exitCode ?? '—' })
                  }}</CommonChip>
                  <CommonBadge v-if="run.revertedTo" tone="warning" data-testid="deploy.run.reverted">{{
                    t('deploy.run.switchedBack', { release: run.revertedTo })
                  }}</CommonBadge>
                  <CommonBadge v-else-if="!run.live" tone="success">{{
                    t('deploy.run.nothingLive')
                  }}</CommonBadge>
                </div>
                <p v-if="run.revertedTo" class="text-text-2 text-xs">
                  {{ t('deploy.run.reverted', { release: run.revertedTo }) }}
                </p>
              </div>
            </div>
            <FailedTail v-if="run.failedTail" :run="run" :tail="run.failedTail" />
          </CommonCard>
          <p
            v-if="run.state === 'cancelled' && run.live"
            class="text-text-2 text-sm"
            role="status"
            data-testid="deploy.run.cancelledLive"
          >
            {{ t('deploy.run.cancelledLive') }}
          </p>
          <div
            v-if="partialLive"
            class="bg-warning-soft flex flex-wrap items-center gap-2 rounded-[var(--suite-radius-card)] px-3 py-2 text-sm"
            role="status"
            data-testid="deploy.run.partial"
          >
            <span class="min-w-0 flex-1">{{
              t('deploy.run.partial', { servers: partialLive.join(', ') })
            }}</span>
            <CommonButton size="sm" data-testid="deploy.run.rollbackAll" @click="rollbackAll">
              <RotateCcw class="size-3.5" aria-hidden="true" />
              {{ t('deploy.run.rollbackAll') }}
            </CommonButton>
          </div>
          <div
            class="grid items-start gap-4"
            :class="run.state === 'failed' ? '' : 'lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]'"
          >
            <CommonCard class="px-2 py-2"><StepList :steps="run.steps" /></CommonCard>
            <div class="grid gap-3">
              <RunServers v-if="run.servers.length > 0" :run="run" />
              <CommonCard
                v-else-if="run.state !== 'failed'"
                class="flex-row items-center gap-3 px-4 py-3"
                data-testid="deploy.run.server"
              >
                <CommonIconTile applet="deploy" :size="32"><ServerIcon aria-hidden="true" /></CommonIconTile>
                <span class="text-text min-w-0 flex-1 truncate font-semibold">{{ run.serverName }}</span>
                <CommonBadge v-if="current" tone="info">{{ stepLabel(current, t) }}</CommonBadge>
              </CommonCard>
              <div v-if="run.state !== 'failed' || showLog" class="flex h-72 min-h-0 flex-col">
                <RunLog />
              </div>
            </div>
          </div>
          <InvestigatePanel v-if="run.state === 'failed'" :run="run" />
          <SmokeChecks v-if="showsSmoke" :environment-key="run.environmentKey" :deploy-id="run.deployId" />
        </template>
      </div>
    </div>
  </div>
</template>
