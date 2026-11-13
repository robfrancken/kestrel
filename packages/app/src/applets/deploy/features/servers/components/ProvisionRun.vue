<script setup lang="ts">
import {
  ArrowLeft,
  Check,
  LoaderCircle,
  Play,
  RotateCw,
  ShieldCheck,
  Sparkles,
  Square,
  X,
} from '@lucide/vue';
import {
  CommonBadge,
  CommonButton,
  CommonCard,
  CommonChip,
  CommonIconTile,
  CommonProgress,
} from '@suite/ui-kit';
import { computed, onBeforeUnmount, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { formatDateTime } from '#app/shared/dates';
import { refusalText, servers } from '../composables/context';
import { isFinalRun, runJobId, runModuleTone, runTone } from '../composables/run';
import { useJobsStore } from '../stores/jobs';
import { useServerPageStore } from '../stores/page';
import { useProvisionStore } from '../stores/provision';
import { useProvisionRunsStore } from '../stores/runs';
import JobView from './JobView.vue';

// A provisioning run (deploy Phase 3 plan §3.3, §3.6, §3.8; DEPLOY-34, DEPLOY-36; UI design pass v2, board
// OrbProvisionRun): the deploy tile, its state as a badge, the system and "N of M modules", a progress bar, the login
// check as a blue strip; its modules as a card (a tick for Applied and Already in place, a spinning ring for the
// current one, tinted) with their states as badges, and
// the current module's job beside them (JobView, whose log is the Server's own text). While an sshd or firewall guard
// waits, whose logins it checks. Cancel while it runs; Continue, and only Continue, for a run this machine lost; why
// it stopped, and Plan again with its profile. Once it finished, the two follow-ups: a Server record for the deploy
// user, and the Project overview's environment links.
const { t } = useI18n();
const page = useServerPageStore();
const runs = useProvisionRunsStore();
const jobs = useJobsStore();
const provision = useProvisionStore();
const ctx = servers();

const run = computed(() => runs.run!);
/** The module states that count as done: applied, already in place, or nothing to do. */
const DONE: ReadonlySet<string> = new Set(['done', 'succeeded', 'skipped']);
const finished = computed(() => run.value.modules.filter((module) => DONE.has(module.state)).length);
const progress = computed(() =>
  run.value.modules.length === 0 ? 0 : Math.round((finished.value / run.value.modules.length) * 100),
);
const final = computed(() => isFinalRun(run.value.state));
/** Why Stop, Continue, Plan again or Save wait: an answer on its way, or the Server record not read yet. */
const runsOff = computed(() => (runs.busy ? t('deploy.server.off.busy') : null));
const planOff = computed(() => (provision.busy ? t('deploy.server.off.busy') : null));
const off = computed(() => runsOff.value ?? planOff.value);
const saveOff = computed(
  () => runsOff.value ?? (page.server === null ? t('deploy.server.off.noServer') : null),
);
const stoppedAt = computed(() => {
  const id = run.value.failedModule;
  return id === null ? null : t(`deploy.provision.module.${id}`);
});
const error = computed(() => (run.value.error ? refusalText(run.value.error, ctx.i18n) : null));
/** The deploy user's own record, once one is saved for this machine. */
const deployServer = computed(
  () => page.peers.find((server) => server.user === run.value.profile.deployUser) ?? null,
);
const canLink = ctx.commands.exists('projects.showOverview');

// The run closes before this view goes, so the run may already be gone here.
watch(
  () => (runs.run ? runJobId(runs.run) : null),
  (id) => {
    if (id === null) jobs.close();
    else void jobs.open(id);
  },
  { immediate: true },
);
onBeforeUnmount(() => jobs.close());

function planAgain(): void {
  const { profile } = run.value;
  runs.close();
  void provision.planFrom(profile);
}

const openServer = (serverId: string): void =>
  void ctx.commands.execute('deploy.openServer', { payload: { serverId } }).catch(() => undefined);
const linkEnvironments = (): void =>
  void ctx.commands.execute('projects.showOverview').catch(() => undefined);
</script>

<template>
  <section
    class="grid min-h-0 content-start gap-3"
    aria-labelledby="deploy-provision-run"
    :data-state="run.state"
    :data-testid="`deploy.provision.run.${run.provisionId}`"
  >
    <p class="sr-only" aria-live="polite" data-testid="deploy.provision.announce">{{ runs.announcement }}</p>
    <header class="flex flex-wrap items-start gap-x-3 gap-y-2">
      <CommonButton
        size="icon-xs"
        variant="ghost"
        class="text-text-2 mt-2.5"
        :aria-label="t('deploy.provision.run.back')"
        :title="t('deploy.provision.run.back')"
        data-testid="deploy.provision.back"
        @click="runs.close()"
      >
        <ArrowLeft class="size-3.5" aria-hidden="true" />
      </CommonButton>
      <CommonIconTile applet="deploy" :size="44"><Sparkles aria-hidden="true" /></CommonIconTile>
      <div class="grid min-w-0 flex-1 gap-1">
        <h3 id="deploy-provision-run" class="text-text text-lg font-semibold">
          {{ t('deploy.provision.run.title', { server: run.serverName }) }}
        </h3>
        <div class="flex flex-wrap items-center gap-1.5">
          <CommonBadge :tone="runTone(run.state)" data-testid="deploy.provision.runState">{{
            t(`deploy.provision.runState.${run.state}`)
          }}</CommonBadge>
          <CommonChip v-if="page.probe?.os">{{ page.probe.os.pretty }}</CommonChip>
          <span class="text-text-3 text-xs" data-testid="deploy.provision.run.count">{{
            t('deploy.provision.run.count', { n: finished, total: run.modules.length })
          }}</span>
          <span class="text-text-3 text-xs">{{ formatDateTime(run.startedAt) }}</span>
        </div>
      </div>
      <CommonButton
        v-if="!final"
        variant="outline"
        :disabled-reason="runsOff"
        data-testid="deploy.provision.cancel"
        @click="runs.cancel()"
      >
        <Square class="size-3.5" aria-hidden="true" />
        {{ t('deploy.provision.run.cancel') }}
      </CommonButton>
      <span
        v-if="off"
        class="text-text-3 basis-full text-xs"
        data-testid="deploy.provision.run.disabledReason"
        >{{ off }}</span
      >
    </header>
    <CommonProgress
      v-if="!final"
      :model-value="progress"
      class="h-1.5"
      :aria-label="t('deploy.provision.run.progress', { n: progress })"
    />
    <p
      v-if="run.state === 'waitingGuard'"
      class="bg-info-soft text-info flex items-center gap-2 rounded-[10px] px-3 py-2 text-sm font-medium"
      role="status"
      data-testid="deploy.provision.guard"
    >
      <ShieldCheck class="size-4 shrink-0" aria-hidden="true" />
      {{
        t('deploy.provision.run.guard', {
          login: page.server?.user ?? '',
          deployUser: run.profile.deployUser,
        })
      }}
    </p>
    <div
      v-if="run.state === 'detached'"
      class="bg-warning-soft flex flex-wrap items-center gap-2 rounded-[var(--suite-radius-card)] px-3 py-2 text-sm"
      role="status"
      data-testid="deploy.provision.detached"
    >
      <span class="min-w-0 flex-1">{{ t('deploy.provision.run.detached') }}</span>
      <CommonButton
        size="sm"
        :disabled-reason="runsOff"
        data-testid="deploy.provision.resume"
        @click="runs.resume()"
      >
        <Play class="size-3.5" aria-hidden="true" />
        {{ t('deploy.provision.run.resume') }}
      </CommonButton>
    </div>
    <div
      v-if="run.state === 'failed'"
      class="bg-danger-soft grid gap-1.5 rounded-[var(--suite-radius-card)] px-3 py-2 text-sm"
      role="alert"
      data-testid="deploy.provision.failure"
    >
      <p class="text-danger font-medium">
        {{
          stoppedAt
            ? t('deploy.provision.run.failedAt', { module: stoppedAt })
            : t('deploy.provision.runState.failed')
        }}
      </p>
      <p v-if="error" class="text-text-2 text-xs">{{ error }}</p>
      <p class="text-text-2 text-xs">{{ t('deploy.provision.run.kept') }}</p>
    </div>
    <p
      v-if="run.state === 'cancelled'"
      class="text-text-2 text-sm"
      role="status"
      data-testid="deploy.provision.cancelled"
    >
      {{ t('deploy.provision.run.cancelled') }}
    </p>
    <CommonButton
      v-if="run.state === 'failed' || run.state === 'cancelled'"
      size="sm"
      class="justify-self-start"
      :disabled-reason="planOff"
      data-testid="deploy.provision.planAgain"
      @click="planAgain"
    >
      <RotateCw class="size-3.5" aria-hidden="true" />
      {{ t('deploy.provision.again') }}
    </CommonButton>
    <section
      v-if="run.state === 'succeeded'"
      class="border-line grid gap-2 rounded-[var(--suite-radius-card)] border px-3 py-2 text-sm"
      data-testid="deploy.provision.succeeded"
    >
      <p class="text-text font-medium" role="status">{{ t('deploy.provision.run.succeeded') }}</p>
      <p class="text-text-2">
        {{ t('deploy.provision.run.followUps', { user: run.profile.deployUser, server: run.serverName }) }}
      </p>
      <div class="flex flex-wrap gap-2">
        <CommonButton
          v-if="deployServer"
          size="sm"
          data-testid="deploy.provision.openDeployServer"
          @click="openServer(deployServer.id)"
          >{{ t('deploy.provision.run.openSaved', { name: deployServer.name }) }}</CommonButton
        >
        <CommonButton
          v-else
          size="sm"
          :disabled-reason="saveOff"
          data-testid="deploy.provision.saveDeployServer"
          @click="runs.saveDeployServer()"
          >{{
            t('deploy.provision.run.save', { user: run.profile.deployUser, server: run.serverName })
          }}</CommonButton
        >
        <span
          v-if="!deployServer && page.server === null"
          class="text-text-3 self-center text-xs"
          data-testid="deploy.provision.saveDeployServer.disabledReason"
          >{{ t('deploy.server.off.noServer') }}</span
        >
        <CommonButton
          v-if="canLink"
          size="sm"
          variant="outline"
          data-testid="deploy.provision.linkEnvironments"
          @click="linkEnvironments"
          >{{ t('deploy.provision.run.link') }}</CommonButton
        >
      </div>
    </section>
    <div class="grid min-h-0 gap-3 lg:grid-cols-[18rem_minmax(0,1fr)]">
      <CommonCard class="content-start px-2 py-2">
        <ol class="grid content-start gap-0.5" :aria-label="t('deploy.provision.modules')">
          <li
            v-for="module in run.modules"
            :key="module.id"
            class="flex min-h-[38px] items-center gap-3 rounded-[10px] px-2.5 py-1.5 text-sm"
            :class="module.id === run.currentModule ? 'bg-info-soft' : ''"
            :data-state="module.state"
            :data-testid="`deploy.provision.runModule.${module.id}`"
          >
            <span
              class="grid size-[22px] shrink-0 place-items-center rounded-full"
              :class="{
                'bg-success-soft text-success': DONE.has(module.state),
                'bg-danger-soft text-danger': module.state === 'failed' || module.state === 'reverted',
                'text-info': module.state === 'running' || module.state === 'waitingGuard',
                'border-line-strong border-[1.5px]': module.state === 'pending',
                'bg-neutral-soft':
                  module.state === 'off' || module.state === 'stopped' || module.state === 'cancelled',
              }"
              aria-hidden="true"
            >
              <Check v-if="DONE.has(module.state)" class="size-3" />
              <X v-else-if="module.state === 'failed' || module.state === 'reverted'" class="size-3" />
              <LoaderCircle
                v-else-if="module.state === 'running' || module.state === 'waitingGuard'"
                class="size-[18px] animate-spin motion-reduce:animate-none"
              />
            </span>
            <span
              class="min-w-0 flex-1 truncate"
              :class="
                module.state === 'pending' || module.state === 'off' ? 'text-text-3' : 'text-text font-medium'
              "
              >{{ t(`deploy.provision.module.${module.id}`) }}</span
            >
            <CommonBadge
              v-if="module.state !== 'pending' && module.state !== 'running'"
              :tone="runModuleTone(module.state)"
              >{{ t(`deploy.provision.runModuleState.${module.state}`) }}</CommonBadge
            >
          </li>
        </ol>
      </CommonCard>
      <JobView v-if="jobs.jobId !== null" embedded />
    </div>
  </section>
</template>
