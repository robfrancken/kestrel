<script setup lang="ts">
import type { DeployStep } from '@suite/contracts';
import { Check, LoaderCircle, X } from '@lucide/vue';
import { useI18n } from 'vue-i18n';

import { formatDuration, stepLabel } from '../composables/view';

// The run's steps (deploy applet design §4.1 "Step list"; UI design pass v2, boards OrbDeployRun and OrbDeployFail): a
// mark in its colour (a tick, a cross, a spinning ring for the current step, an empty ring for those to come, a faint
// one for those skipped), the built-in's name or the command line (cut, with a tooltip), and the duration, or Skipped,
// in grey (calm-UI pass 11: no filled circles or chips). The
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
        class="grid size-[22px] shrink-0 place-items-center"
        :class="{
          'text-success': step.state === 'ok',
          'text-danger': step.state === 'failed',
          'text-info': step.state === 'running',
        }"
        aria-hidden="true"
      >
        <Check v-if="step.state === 'ok'" class="size-4" />
        <X v-else-if="step.state === 'failed'" class="size-4" />
        <LoaderCircle
          v-else-if="step.state === 'running'"
          class="size-[18px] animate-spin motion-reduce:animate-none"
        />
        <span
          v-else
          class="size-3 rounded-full border-[1.5px]"
          :class="step.state === 'pending' ? 'border-line-strong' : 'border-line'"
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
      <span v-if="step.state === 'skipped'" class="text-text-3 shrink-0 text-xs">{{
        t('deploy.run.skipped')
      }}</span>
      <span v-else-if="took(step)" class="text-text-3 shrink-0 text-xs tabular-nums">{{ took(step) }}</span>
    </li>
  </ol>
</template>
