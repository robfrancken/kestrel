<script setup lang="ts">
import { CommonButton } from '@suite/ui-kit';
import { useI18n } from 'vue-i18n';

import { homeAge, useNow } from '#app/shell/components/home/age';
import { runTone } from '../composables/run';
import { areaAction, facts, jobTone } from '../composables/view';
import { useJobsStore } from '../stores/jobs';
import { useServerPageStore } from '../stores/page';
import { useProvisionRunsStore } from '../stores/runs';
import ActivityRow from './ActivityRow.vue';
import JobView from './JobView.vue';

// The Server's Activity (design §4.1 "Server page"): its jobs from every Project and machine that changed it through
// {applet.deploy}, newest first; one opens over the list, at its steps. Above them, this machine's provisioning runs
// (deploy Phase 3 plan §3.8), newest first: one opens in the Provision tab, read only.
const { t } = useI18n();
const jobs = useJobsStore();
const runs = useProvisionRunsStore();
const page = useServerPageStore();
const now = useNow();

function openRun(provisionId: string): void {
  void runs.open(provisionId);
  page.tab = 'provision';
}

const where = (environmentKey: string | null): string =>
  environmentKey ?? t('deploy.server.activity.serverLevel');

const age = (iso: string): string =>
  homeAge(iso, now.value, 'short', {
    now: t('shell.home.age.now'),
    yesterday: t('shell.home.age.yesterday'),
  });
</script>

<template>
  <JobView v-if="jobs.jobId !== null" />
  <section v-else class="grid content-start gap-2 p-4" data-testid="deploy.server.activity">
    <section
      v-if="runs.runs.length > 0"
      class="grid gap-1"
      aria-labelledby="deploy-provision-history"
      data-testid="deploy.provision.history"
    >
      <h3 id="deploy-provision-history" class="text-text-2 px-3 text-xs font-medium">
        {{ t('deploy.provision.history.title') }}
      </h3>
      <ul class="grid gap-0.5">
        <li v-for="run in runs.runs" :key="run.provisionId">
          <ActivityRow
            :title="t('deploy.changes.area.provision')"
            :detail="
              facts(
                where(run.environmentKey),
                run.failedModule === null
                  ? null
                  : t('deploy.provision.history.stoppedAt', {
                      module: t(`deploy.provision.module.${run.failedModule}`),
                    }),
              )
            "
            :tone="runTone(run.state)"
            :state="t(`deploy.provision.runState.${run.state}`)"
            :age="age(run.startedAt)"
            :data-testid="`deploy.provision.row.${run.provisionId}`"
            @open="openRun(run.provisionId)"
          />
        </li>
      </ul>
      <CommonButton
        v-if="runs.nextCursor !== null"
        variant="ghost"
        size="sm"
        class="justify-self-start"
        :disabled-reason="runs.loading ? t('deploy.server.off.loading') : null"
        data-testid="deploy.provision.history.more"
        @click="runs.more()"
        >{{ t('deploy.server.activity.more') }}</CommonButton
      >
      <p
        v-if="runs.loading && runs.nextCursor !== null"
        class="text-text-3 text-xs"
        data-testid="deploy.provision.history.more.disabledReason"
      >
        {{ t('deploy.server.off.loading') }}
      </p>
    </section>
    <h3 v-if="runs.runs.length > 0" class="text-text-2 mt-2 px-3 text-xs font-medium">
      {{ t('deploy.server.activity.jobs') }}
    </h3>
    <p
      v-if="jobs.jobs.length === 0 && !jobs.loading"
      class="text-text-2 text-sm"
      data-testid="deploy.server.activity.empty"
    >
      {{ t('deploy.server.activity.empty') }}
    </p>
    <ul v-else class="grid gap-0.5" :aria-label="t('deploy.server.tabs.activity')">
      <li v-for="job in jobs.jobs" :key="job.jobId">
        <ActivityRow
          :title="areaAction(t, job.area, job.action)"
          :detail="where(job.environmentKey)"
          :tone="jobTone(job.state)"
          :state="t(`deploy.job.state.${job.state}`)"
          :age="age(job.startedAt)"
          :data-testid="`deploy.job.row.${job.jobId}`"
          @open="jobs.open(job.jobId)"
        />
      </li>
    </ul>
    <CommonButton
      v-if="jobs.nextCursor !== null"
      variant="ghost"
      size="sm"
      class="justify-self-start"
      :disabled-reason="jobs.loading ? t('deploy.server.off.loading') : null"
      data-testid="deploy.server.activity.more"
      @click="jobs.more()"
      >{{ t('deploy.server.activity.more') }}</CommonButton
    >
    <p
      v-if="jobs.loading && jobs.nextCursor !== null"
      class="text-text-3 text-xs"
      data-testid="deploy.server.activity.more.disabledReason"
    >
      {{ t('deploy.server.off.loading') }}
    </p>
  </section>
</template>
