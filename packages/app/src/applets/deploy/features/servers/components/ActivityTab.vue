<script setup lang="ts">
import { CommonButton } from '@suite/ui-kit';
import { useI18n } from 'vue-i18n';

import StatusPill from '#app/shared/components/StatusPill.vue';
import { homeAge, useNow } from '#app/shell/components/home/age';
import { areaAction, jobTone } from '../composables/view';
import { useJobsStore } from '../stores/jobs';
import JobView from './JobView.vue';

// The Server's Activity (design §4.1 "Server page"): its jobs from every Project and machine that changed it through
// {applet.deploy}, newest first; one opens over the list, at its steps.
const { t } = useI18n();
const jobs = useJobsStore();
const now = useNow();

const age = (iso: string): string =>
  homeAge(iso, now.value, 'short', {
    now: t('shell.home.age.now'),
    yesterday: t('shell.home.age.yesterday'),
  });
</script>

<template>
  <JobView v-if="jobs.jobId !== null" />
  <section v-else class="grid content-start gap-2 p-4" data-testid="deploy.server.activity">
    <p
      v-if="jobs.jobs.length === 0 && !jobs.loading"
      class="text-text-2 text-sm"
      data-testid="deploy.server.activity.empty"
    >
      {{ t('deploy.server.activity.empty') }}
    </p>
    <ul v-else class="grid gap-0.5" :aria-label="t('deploy.server.tabs.activity')">
      <li v-for="job in jobs.jobs" :key="job.jobId">
        <button
          type="button"
          class="hover:bg-surface-3 focus-visible:ring-ring grid w-full grid-cols-[minmax(0,1fr)_auto_3.5rem] items-center gap-3 rounded-md px-3 py-1.5 text-left text-sm outline-none focus-visible:ring-2"
          :data-testid="`deploy.job.row.${job.jobId}`"
          @click="jobs.open(job.jobId)"
        >
          <span class="flex min-w-0 items-baseline gap-2">
            <span class="text-text truncate">{{ areaAction(t, job.area, job.action) }}</span>
            <span class="text-text-3 truncate text-xs">{{
              job.environmentKey ?? t('deploy.server.activity.serverLevel')
            }}</span>
          </span>
          <StatusPill :tone="jobTone(job.state)" :label="t(`deploy.job.state.${job.state}`)" />
          <span class="text-text-3 text-right text-xs tabular-nums">{{ age(job.startedAt) }}</span>
        </button>
      </li>
    </ul>
    <CommonButton
      v-if="jobs.nextCursor !== null"
      variant="ghost"
      size="sm"
      class="justify-self-start"
      :disabled="jobs.loading"
      data-testid="deploy.server.activity.more"
      @click="jobs.more()"
      >{{ t('deploy.server.activity.more') }}</CommonButton
    >
  </section>
</template>
