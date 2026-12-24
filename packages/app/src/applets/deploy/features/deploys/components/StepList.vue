<script setup lang="ts">
import type { DeployStep } from '@suite/contracts';
import { Check, LoaderCircle, X } from '@lucide/vue';
import { CommonChip } from '@suite/ui-kit';
import { useI18n } from 'vue-i18n';

import { formatDuration, stepLabel } from '../composables/view';

// The run's steps (deploy applet design §4.1 "Step list"; UI design pass v2, boards OrbDeployRun and OrbDeployFail): a
// round mark (a tick, a cross, a spinning ring for the current step, an empty ring for those to come, grey for those
// skipped), the built-in's name or the command line (cut, with a tooltip), and the duration as a chip, or Skipped. The
// current step is tinted. A list, with each state in words for assistive technology.
defineProps<{ steps: readonly DeployStep[] }>();
const { t } = useI18n();

const label = (step: DeployStep): string => stepLabel(step, t);
function took(step: DeployStep): string {
  const d = formatDuration(step.durationMs);
  return d === null ? '' : t('deploy.duration', d);
}
const quiet = (step: DeployStep): boolean =>
  step.state === 'pending' || step.state === 'skipped' || step.state === 'cancelled';
</script>

<template>
  <!-- One column no wider than the list, so a long command truncates instead of pushing its time out of the card. -->
  <ol
    class="grid grid-cols-1 content-start gap-0.5"
    :aria-label="t('deploy.run.steps')"
    data-testid="deploy.run.steps"
  >
    <li
      v-for="step in steps"
      :key="step.id"
      class="flex min-h-[38px] items-center gap-3 rounded-[10px] px-2.5 py-1.5 text-sm"
      :class="step.state === 'running' ? 'bg-info-soft' : ''"
      :data-state="step.state"
      :data-testid="`deploy.run.step.${step.id}`"
    >
      <span
        class="grid size-[22px] shrink-0 place-items-center rounded-full"
        :class="{
          'bg-success-soft text-success': step.state === 'ok',
          'bg-danger-soft text-danger': step.state === 'failed',
          'text-info': step.state === 'running',
          'border-line-strong border-[1.5px]': step.state === 'pending',
          'bg-neutral-soft': step.state === 'skipped' || step.state === 'cancelled',
        }"
        aria-hidden="true"
      >
        <Check v-if="step.state === 'ok'" class="size-3" />
        <X v-else-if="step.state === 'failed'" class="size-3" />
        <LoaderCircle
          v-else-if="step.state === 'running'"
          class="size-[18px] animate-spin motion-reduce:animate-none"
        />
      </span>
      <span
        class="min-w-0 flex-1 truncate"
        :class="[
          step.command === null ? 'font-medium' : 'font-mono text-xs',
          quiet(step) ? 'text-text-3' : 'text-text',
        ]"
        :title="label(step)"
      >
        {{ label(step) }}
        <span class="sr-only">{{ t(`deploy.stepState.${step.state}`) }}</span>
      </span>
      <CommonChip v-if="step.state === 'skipped'">{{ t('deploy.run.skipped') }}</CommonChip>
      <CommonChip v-else-if="took(step)" class="tabular-nums">{{ took(step) }}</CommonChip>
    </li>
  </ol>
</template>
