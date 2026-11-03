<script setup lang="ts">
import { ArrowLeft, Play, RotateCw, Square } from '@lucide/vue';
import { CommonButton } from '@suite/ui-kit';
import { computed, onBeforeUnmount, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import StatusPill from '#app/shared/components/StatusPill.vue';
import { formatDateTime } from '#app/shared/dates';
import { refusalText, servers } from '../composables/context';
import { isFinalRun, runJobId, runModuleTone, runTone } from '../composables/run';
import { useJobsStore } from '../stores/jobs';
import { useServerPageStore } from '../stores/page';
import { useProvisionStore } from '../stores/provision';
import { useProvisionRunsStore } from '../stores/runs';
import JobView from './JobView.vue';

// A provisioning run (deploy Phase 3 plan §3.3, §3.6, §3.8; DEPLOY-34, DEPLOY-36): its modules with their states, and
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
    <header class="flex flex-wrap items-center gap-x-2 gap-y-1.5">
      <CommonButton
        size="icon-xs"
        variant="ghost"
        class="text-text-2"
        :aria-label="t('deploy.provision.run.back')"
        :title="t('deploy.provision.run.back')"
        data-testid="deploy.provision.back"
        @click="runs.close()"
      >
        <ArrowLeft class="size-3.5" aria-hidden="true" />
      </CommonButton>
      <h3 id="deploy-provision-run" class="text-sm font-semibold">
        {{ t('deploy.provision.run.title', { server: run.serverName }) }}
      </h3>
      <StatusPill
        :tone="runTone(run.state)"
        :label="t(`deploy.provision.runState.${run.state}`)"
        data-testid="deploy.provision.runState"
      />
      <span class="text-text-3 text-xs">{{ formatDateTime(run.startedAt) }}</span>
      <CommonButton
        v-if="!final"
        size="sm"
        variant="outline"
        class="ml-auto"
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
    <p
      v-if="run.state === 'waitingGuard'"
      class="bg-warning-soft text-text rounded-[var(--suite-radius-card)] px-3 py-2 text-sm"
      role="status"
      data-testid="deploy.provision.guard"
    >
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
    <div class="grid min-h-0 grid-cols-[16rem_minmax(0,1fr)] gap-3">
      <ol class="grid content-start gap-0.5" :aria-label="t('deploy.provision.modules')">
        <li
          v-for="module in run.modules"
          :key="module.id"
          class="flex items-center gap-2 rounded-md px-2 py-1 text-xs"
          :class="module.id === run.currentModule ? 'bg-surface-3' : ''"
          :data-state="module.state"
          :data-testid="`deploy.provision.runModule.${module.id}`"
        >
          <span class="text-text min-w-0 flex-1 truncate">{{
            t(`deploy.provision.module.${module.id}`)
          }}</span>
          <StatusPill
            :tone="runModuleTone(module.state)"
            :label="t(`deploy.provision.runModuleState.${module.state}`)"
          />
        </li>
      </ol>
      <JobView v-if="jobs.jobId !== null" embedded />
    </div>
  </section>
</template>
