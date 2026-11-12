<script setup lang="ts">
import { ArrowLeft, RotateCcw, RotateCw, Square } from '@lucide/vue';
import { CommonButton, CommonSpinner } from '@suite/ui-kit';
import { computed, onBeforeUnmount, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import EnvironmentBadge from '#app/shared/components/EnvironmentBadge.vue';
import ShortcutHint from '#app/shared/components/ShortcutHint.vue';
import StatusPill from '#app/shared/components/StatusPill.vue';
import { formatDuration, isFinal, runTone, shortSha, stepName } from '../composables/view';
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

// A run (deploy applet design §4.1 "Run tab"): its kind, environment, branch@sha, state in words and colour, elapsed
// time and Cancel (⌘.); the step list beside the plan (while it waits for approval) and the log. A failed run names its
// step, exit code and last lines; a detached one offers Reconnect. Only step changes are announced. A run on several
// Servers shows each Server's leg, and one that failed after some Servers switched offers Roll back all (deploy Phase 2
// plan §3.7), which undoes the whole deploy on every Server as one run with one approval. A failed run's tail links its
// stack frames into the editor, and its Investigate row offers the hand-offs of workflow 9 (Phase 2 plan §3.8). A run
// that succeeded shows the recipe's smoke checks, with Run (deploy Phase 4 plan §3.1.2), when the recipe lists some or
// deploy.runSmokeChecks opened it. UI design pass (board OrbPlan): while the run waits for approval, its plan is the
// whole page (PlanPanel), with the steps so far and the log folded into it.
const { t } = useI18n();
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
    <template v-else>
      <header class="border-line flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1.5 border-b px-4 py-3">
        <CommonButton
          size="icon-xs"
          variant="ghost"
          class="text-text-2"
          :aria-label="t('deploy.run.back', { environment: envName })"
          :title="t('deploy.run.back', { environment: envName })"
          data-testid="deploy.run.back"
          @click="ui.closeRun()"
        >
          <ArrowLeft class="size-3.5" aria-hidden="true" />
        </CommonButton>
        <template v-if="run">
          <h2 class="text-title font-semibold" data-testid="deploy.run.kind">
            {{ t(`deploy.kind.${run.kind}`) }}
          </h2>
          <EnvironmentBadge v-if="environment" :environment="environment.tag" :label="environment.name" />
          <span class="text-text-2 font-mono text-xs" data-testid="deploy.run.revision">{{ revision }}</span>
          <StatusPill
            :tone="runTone(run.state)"
            :label="t(`deploy.state.${run.state}`)"
            data-testid="deploy.run.state"
          />
          <CommonSpinner
            v-if="run.state === 'preparing' || run.state === 'running'"
            class="text-text-3 size-3.5"
            aria-hidden="true"
          />
          <span class="text-text-3 text-xs tabular-nums" data-testid="deploy.run.elapsed">{{ elapsed }}</span>
          <span class="ml-auto flex items-center gap-1.5">
            <CommonButton
              v-if="!final"
              size="sm"
              variant="outline"
              data-testid="deploy.run.cancel"
              @click="store.cancel()"
            >
              <Square class="size-3.5" aria-hidden="true" />
              {{ t(run.state === 'awaitingApproval' ? 'deploy.plan.discard' : 'deploy.run.cancel') }}
            </CommonButton>
            <ShortcutHint
              v-if="!final"
              :command-id="run.state === 'awaitingApproval' ? 'deploy.discardPlan' : 'deploy.cancel'"
            />
          </span>
        </template>
      </header>
      <div v-if="run" class="grid min-h-0 flex-1 grid-cols-[232px_minmax(0,1fr)]">
        <div class="border-line min-h-0 overflow-auto border-r">
          <StepList :steps="run.steps" />
        </div>
        <div class="flex min-h-0 flex-col gap-3 p-3">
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
          <div
            v-if="run.state === 'failed'"
            class="bg-danger-soft grid gap-1.5 rounded-[var(--suite-radius-card)] px-3 py-2 text-sm"
            role="alert"
            data-testid="deploy.run.failure"
          >
            <p class="text-danger font-medium">
              {{
                failedStep
                  ? t('deploy.run.failedAt', {
                      step: failedStep.name,
                      code: failedStep.exitCode ?? '—',
                    })
                  : (run.error?.message ?? t('deploy.state.failed'))
              }}
            </p>
            <p v-if="run.revertedTo" class="text-text-2 text-xs" data-testid="deploy.run.reverted">
              {{ t('deploy.run.reverted', { release: run.revertedTo }) }}
            </p>
            <FailedTail v-if="run.failedTail" :run="run" :tail="run.failedTail" />
          </div>
          <InvestigatePanel v-if="run.state === 'failed'" :run="run" />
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
          <RunServers v-if="run.servers.length > 0" :run="run" />
          <SmokeChecks v-if="showsSmoke" :environment-key="run.environmentKey" :deploy-id="run.deployId" />
          <RunLog />
        </div>
      </div>
    </template>
  </div>
</template>
