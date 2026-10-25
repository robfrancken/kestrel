<script setup lang="ts">
import type { ServerJobStep } from '@suite/contracts';
import {
  ArrowLeft,
  CircleCheck,
  CircleDashed,
  CircleSlash,
  CircleX,
  LoaderCircle,
  RotateCw,
  Square,
} from '@lucide/vue';
import { CommonButton } from '@suite/ui-kit';
import { computed, nextTick, useTemplateRef, watch, type Component } from 'vue';
import { useI18n } from 'vue-i18n';

import StatusPill from '#app/shared/components/StatusPill.vue';
import { formatDateTime } from '#app/shared/dates';
import { refusalText, servers } from '../composables/context';
import { areaAction, isFinalJob, jobTone } from '../composables/view';
import { useJobsStore } from '../stores/jobs';
import OperationList from './OperationList.vue';

// One job on the Server (deploy Phase 2 plan §3.1, §3.5): what it changes, its state in words and colour, Cancel while
// it runs (the job restores the files past `files`), the firewall guard's deadline, and why it failed or was reverted.
// Its steps stream beside its log, which is the Server's own output: text, never HTML. Only step changes are announced.
// `embedded`: a provisioning run's module job, under the run's own Cancel, with no Back to Activity.
const props = withDefaults(defineProps<{ embedded?: boolean }>(), { embedded: false });
const { t } = useI18n();
const jobs = useJobsStore();
const job = computed(() => jobs.job);
const final = computed(() => job.value !== null && isFinalJob(job.value.state));

/** Each step state's icon, the icon's tone and the row's tint. */
const LOOK: Readonly<Record<ServerJobStep['state'], readonly [Component, string, string]>> = {
  pending: [CircleDashed, 'text-text-3', ''],
  running: [LoaderCircle, 'text-warning animate-spin motion-reduce:animate-none', 'bg-surface-3'],
  ok: [CircleCheck, 'text-success', ''],
  failed: [CircleX, 'text-danger', 'bg-danger-soft'],
  skipped: [CircleSlash, 'text-text-3', ''],
  cancelled: [CircleSlash, 'text-text-3', ''],
};

const took = (step: ServerJobStep): string =>
  step.durationMs === null
    ? ''
    : t('deploy.job.seconds', { n: Math.max(0, Math.round(step.durationMs / 1000)) });

const failure = computed(() => {
  const shown = job.value;
  if (!shown || (shown.state !== 'failed' && shown.state !== 'reverted')) return null;
  const step = shown.steps.find((s) => s.id === shown.failedStep) ?? null;
  return {
    line: step
      ? t('deploy.job.failedAt', {
          step: t(`deploy.job.stepName.${step.id}`),
          code: step.exitCode ?? '—',
        })
      : t(`deploy.job.state.${shown.state}`),
    error: shown.error ? refusalText(shown.error, servers().i18n) : null,
  };
});

const logEl = useTemplateRef<HTMLElement>('log');
watch(
  () => jobs.log,
  async () => {
    const el = logEl.value;
    const atEnd = el === null || el.scrollHeight - el.scrollTop - el.clientHeight <= 4;
    await nextTick();
    if (atEnd && logEl.value) logEl.value.scrollTop = logEl.value.scrollHeight;
  },
);
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col" data-testid="deploy.job">
    <p class="sr-only" aria-live="polite" data-testid="deploy.job.announce">{{ jobs.announcement }}</p>
    <header class="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1.5 px-4 pt-3 pb-2">
      <CommonButton
        v-if="!props.embedded"
        size="icon-xs"
        variant="ghost"
        class="text-text-2"
        :aria-label="t('deploy.job.back')"
        :title="t('deploy.job.back')"
        data-testid="deploy.job.back"
        @click="jobs.close()"
      >
        <ArrowLeft class="size-3.5" aria-hidden="true" />
      </CommonButton>
      <template v-if="job">
        <h3 class="text-sm font-semibold" data-testid="deploy.job.heading">
          {{ areaAction(t, job.area, job.action) }}
        </h3>
        <span v-if="job.environmentKey" class="text-text-2 text-xs">{{ job.environmentKey }}</span>
        <StatusPill
          :tone="jobTone(job.state)"
          :label="t(`deploy.job.state.${job.state}`)"
          data-testid="deploy.job.state"
        />
        <span class="text-text-3 text-xs">{{ formatDateTime(job.startedAt) }}</span>
        <CommonButton
          v-if="!final && !props.embedded"
          size="sm"
          variant="outline"
          class="ml-auto"
          data-testid="deploy.job.cancel"
          @click="jobs.cancel()"
        >
          <Square class="size-3.5" aria-hidden="true" />
          {{ t('deploy.job.cancel') }}
        </CommonButton>
      </template>
    </header>
    <div v-if="job" class="grid min-h-0 flex-1 content-start gap-3 overflow-auto px-4 pb-4">
      <p
        v-if="job.state === 'waitingGuard' && job.guardDeadline"
        class="bg-warning-soft text-text rounded-[var(--suite-radius-card)] px-3 py-2 text-sm"
        role="status"
        data-testid="deploy.job.guard"
      >
        {{ t('deploy.job.guard', { time: formatDateTime(job.guardDeadline), server: job.serverName }) }}
      </p>
      <div
        v-if="job.state === 'detached'"
        class="bg-warning-soft flex items-center gap-2 rounded-[var(--suite-radius-card)] px-3 py-2 text-sm"
        role="status"
        data-testid="deploy.job.detached"
      >
        <span class="flex-1">{{ t('deploy.job.detached', { server: job.serverName }) }}</span>
        <CommonButton size="sm" data-testid="deploy.job.retry" @click="jobs.retry()">
          <RotateCw class="size-3.5" aria-hidden="true" />
          {{ t('deploy.job.retry') }}
        </CommonButton>
      </div>
      <div
        v-if="failure"
        class="bg-danger-soft grid gap-1.5 rounded-[var(--suite-radius-card)] px-3 py-2 text-sm"
        role="alert"
        data-testid="deploy.job.failure"
      >
        <p class="text-danger font-medium">{{ failure.line }}</p>
        <p v-if="job.reverted" class="text-text-2 text-xs">{{ t('deploy.job.reverted') }}</p>
        <p v-if="failure.error" class="text-text-2 text-xs">{{ failure.error }}</p>
        <pre
          v-if="job.failedTail"
          class="bg-surface-1 max-h-40 overflow-auto rounded p-2 font-mono text-xs whitespace-pre-wrap"
          tabindex="0"
          data-testid="deploy.job.failedTail"
          v-text="job.failedTail"
        />
      </div>
      <p
        v-if="job.state === 'cancelled'"
        class="text-text-2 text-sm"
        role="status"
        data-testid="deploy.job.cancelled"
      >
        {{ t(job.reverted ? 'deploy.job.cancelledReverted' : 'deploy.job.cancelledClean') }}
      </p>
      <div class="grid min-h-48 grid-cols-[200px_minmax(0,1fr)] gap-3">
        <ol
          class="grid content-start gap-0.5"
          :aria-label="t('deploy.job.steps')"
          data-testid="deploy.job.steps"
        >
          <li
            v-for="step in job.steps"
            :key="step.id"
            class="flex items-center gap-2 rounded-md px-2 py-1 text-xs"
            :class="LOOK[step.state][2]"
            :data-state="step.state"
            :data-testid="`deploy.job.step.${step.id}`"
          >
            <component
              :is="LOOK[step.state][0]"
              class="size-3.5 shrink-0"
              :class="LOOK[step.state][1]"
              aria-hidden="true"
            />
            <span class="text-text min-w-0 flex-1 truncate">
              {{ t(`deploy.job.stepName.${step.id}`) }}
              <span class="sr-only">{{ t(`deploy.job.stepState.${step.state}`) }}</span>
            </span>
            <span class="text-text-3 tabular-nums">{{ took(step) }}</span>
          </li>
        </ol>
        <pre
          ref="log"
          role="log"
          aria-live="off"
          tabindex="0"
          class="bg-surface-2 text-text-2 focus-visible:ring-ring max-h-80 min-h-0 overflow-auto rounded-md px-3 py-2 font-mono text-[12.5px] leading-[18px] outline-none focus-visible:ring-2"
          :aria-label="t('deploy.job.log')"
          data-testid="deploy.job.log"
          v-text="jobs.log === '' ? t('deploy.job.noOutput') : jobs.log"
        />
      </div>
      <section class="grid gap-1.5" data-testid="deploy.job.changes">
        <h4 class="text-text-2 text-xs font-medium">{{ t('deploy.job.changes') }}</h4>
        <OperationList :operations="job.changeSet.operations" prefix="deploy.job.operation" />
      </section>
    </div>
  </div>
</template>
