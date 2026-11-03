<script setup lang="ts">
import { toSuiteError } from '@suite/contracts';
import { CommonButton, CommonProgress } from '@suite/ui-kit';
import { shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import EmptyState from '#app/shared/components/EmptyState.vue';
import ErrorBlock from '#app/shared/components/ErrorBlock.vue';
import ErrorDialog from '#app/shared/components/ErrorDialog.vue';
import StatusPill from '#app/shared/components/StatusPill.vue';
import type { Failure } from '#app/shared/failure';
import { useShell } from '#app/shell/use-shell';
import { formatProgress, percent } from '../composables/progress';
import { useJobsStore, type JobEntry } from '../stores/jobs';

// The `jobs` bottom panel (WP 2.5 item 6): running and finished jobs with progress, cancel, "Reveal in folder" for
// outputs, and the error log of a failed job.
const jobs = useJobsStore();
const ctx = useShell();
const { t, locale } = useI18n();
const openLogs = shallowRef<ReadonlySet<string>>(new Set());
const cancelling = shallowRef<ReadonlySet<string>>(new Set());
const failure = shallowRef<Failure | null>(null);

const STATUS_TONE = {
  running: 'neutral',
  ok: 'success',
  error: 'danger',
  cancelled: 'neutral',
} as const;

function toggleLog(jobId: string): void {
  const next = new Set(openLogs.value);
  if (!next.delete(jobId)) next.add(jobId);
  openLogs.value = next;
}

async function cancel(job: JobEntry): Promise<void> {
  cancelling.value = new Set([...cancelling.value, job.jobId]);
  try {
    await ctx.core.jobs.cancel({ jobId: job.jobId });
  } catch (error) {
    failure.value = { title: t('transfer.jobs.cancelFailed'), error: toSuiteError(error) };
  } finally {
    const next = new Set(cancelling.value);
    next.delete(job.jobId);
    cancelling.value = next;
  }
}

// UI clarity: why Stop job is disabled, or null when it isn't.
const stopBlocked = (job: JobEntry): string | null =>
  cancelling.value.has(job.jobId) ? t('transfer.jobs.stopping') : null;

const hasLog = (job: JobEntry): boolean =>
  job.error !== null || (job.status === 'error' && job.summary !== null);
</script>

<template>
  <div class="flex h-full flex-col overflow-auto text-sm" data-testid="transfer.jobs.panel">
    <div
      v-if="jobs.jobs.some((j) => j.status !== 'running')"
      class="border-line flex justify-end border-b px-3 py-1"
    >
      <CommonButton
        size="sm"
        variant="ghost"
        data-testid="transfer.jobs.clear"
        @click="jobs.clearFinished()"
        >{{ t('transfer.jobs.clear') }}</CommonButton
      >
    </div>
    <EmptyState
      v-if="jobs.jobs.length === 0"
      :title="t('transfer.jobs.empty')"
      :description="t('transfer.jobs.emptyHelp')"
      :action="{ label: t('transfer.jobs.backup'), commandId: 'transfer.backup' }"
      data-testid="transfer.jobs.empty"
    />
    <ul v-else class="divide-y">
      <li
        v-for="job in jobs.jobs"
        :key="job.jobId"
        class="grid gap-1.5 px-3 py-2"
        :data-testid="`transfer.jobs.row.${job.jobId}`"
      >
        <div class="flex items-center gap-2">
          <!-- Written by the core (WP 5.22 Q7): data. -->
          <span class="min-w-0 flex-1 truncate font-medium" :title="job.title" translate="no">{{
            job.title
          }}</span>
          <StatusPill
            :tone="STATUS_TONE[job.status]"
            :label="t(`transfer.jobs.status.${job.status}`)"
            :data-testid="`transfer.jobs.row.${job.jobId}.status`"
          />
          <!-- A disabled button gets no pointer events: the wrapper carries the reason's tooltip. -->
          <span
            v-if="job.status === 'running'"
            class="inline-flex"
            :title="stopBlocked(job) ?? undefined"
            :tabindex="stopBlocked(job) ? 0 : undefined"
            :data-testid="`transfer.jobs.row.${job.jobId}.cancel.reason`"
          >
            <CommonButton
              size="sm"
              variant="outline"
              :disabled="stopBlocked(job) !== null"
              :title="t('transfer.jobs.stopHelp')"
              :data-testid="`transfer.jobs.row.${job.jobId}.cancel`"
              @click="cancel(job)"
              >{{ t('transfer.jobs.stop') }}</CommonButton
            >
          </span>
          <CommonButton
            v-if="job.status === 'ok' && job.outputPath"
            size="sm"
            variant="outline"
            :data-testid="`transfer.jobs.row.${job.jobId}.reveal`"
            @click="ctx.platform.showItemInFolder(job.outputPath)"
            >{{ t('transfer.jobs.reveal') }}</CommonButton
          >
          <CommonButton
            v-if="hasLog(job)"
            size="sm"
            variant="ghost"
            :aria-expanded="openLogs.has(job.jobId)"
            :data-testid="`transfer.jobs.row.${job.jobId}.showLog`"
            @click="toggleLog(job.jobId)"
            >{{
              openLogs.has(job.jobId) ? t('transfer.jobs.hideLog') : t('transfer.jobs.showLog')
            }}</CommonButton
          >
        </div>
        <div
          v-if="job.status === 'running'"
          class="flex items-center gap-2"
          data-testid="transfer.jobs.progress"
        >
          <CommonProgress class="h-1.5 flex-1" :model-value="percent(job)" />
          <span class="shrink-0 text-xs text-muted-foreground tabular-nums">{{
            formatProgress(job, t, locale)
          }}</span>
        </div>
        <p v-else-if="job.status === 'ok' && job.summary" class="text-xs text-muted-foreground">
          {{ job.summary }}
        </p>
        <div
          v-if="openLogs.has(job.jobId)"
          class="grid max-h-48 gap-1.5 overflow-auto"
          :data-testid="`transfer.jobs.row.${job.jobId}.log`"
        >
          <ErrorBlock v-if="job.error" :error="job.error" />
          <pre
            v-if="job.summary"
            class="border-line bg-surface-1 rounded-xl border p-2 font-mono text-xs whitespace-pre-wrap"
            >{{ job.summary }}</pre>
        </div>
      </li>
    </ul>
    <ErrorDialog v-model:failure="failure" />
  </div>
</template>
